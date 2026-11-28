using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace HyperCord;

public sealed class MainForm : Form
{
    private const string StartUrl = "https://hc.nexxrt.com";
    private readonly WebView2 _webView;
    private readonly NotifyIcon _trayIcon;
    private bool _reallyExiting;
    private bool _isPipMode;
    private Rectangle _savedBounds;
    private FormWindowState _savedWindowState = FormWindowState.Normal;

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool FlashWindowEx(ref FLASHWINFO pwfi);

    [StructLayout(LayoutKind.Sequential)]
    private struct FLASHWINFO
    {
        public uint cbSize;
        public IntPtr hwnd;
        public uint dwFlags;
        public uint uCount;
        public uint dwTimeout;
    }

    public MainForm()
    {
        Text = "HyperCord";
        Width = 1280;
        Height = 820;
        MinimumSize = new Size(420, 600);
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.FromArgb(30, 31, 34); // #1E1F22
        Icon = CreateAppIcon();

        EnableDarkTitleBar();

        _webView = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = Color.FromArgb(30, 31, 34)
        };
        Controls.Add(_webView);

        var trayMenu = new ContextMenuStrip();
        trayMenu.Items.Add("Открыть HyperCord", null, (_, _) => RestoreFromTray());
        trayMenu.Items.Add("Перезагрузить", null, (_, _) => _webView.CoreWebView2?.Reload());
        trayMenu.Items.Add(new ToolStripSeparator());
        trayMenu.Items.Add("Выход", null, (_, _) =>
        {
            _reallyExiting = true;
            _trayIcon!.Visible = false;
            Application.Exit();
        });

        _trayIcon = new NotifyIcon
        {
            Icon = Icon,
            Text = "HyperCord",
            ContextMenuStrip = trayMenu,
            Visible = true
        };
        _trayIcon.DoubleClick += (_, _) => RestoreFromTray();
        _trayIcon.BalloonTipClicked += (_, _) => RestoreFromTray();

        Load += async (_, _) => await InitWebViewAsync();
        FormClosing += OnMainFormClosing;
    }

    private void EnableDarkTitleBar()
    {
        try
        {
            int useDark = 1;
            // DWMWA_USE_IMMERSIVE_DARK_MODE = 20 (Win11 / Win10 20H1+), fallback 19
            if (DwmSetWindowAttribute(Handle, 20, ref useDark, sizeof(int)) != 0)
            {
                DwmSetWindowAttribute(Handle, 19, ref useDark, sizeof(int));
            }
        }
        catch
        {
            // Ignore on older Windows
        }
    }

    private async System.Threading.Tasks.Task InitWebViewAsync()
    {
        try
        {
            var userDataDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "HyperCord",
                "WebView2"
            );
            Directory.CreateDirectory(userDataDir);

            var envOptions = new CoreWebView2EnvironmentOptions(
                additionalBrowserArguments: "--autoplay-policy=no-user-gesture-required --enable-features=WebRTCPipeWireCapturer"
            );
            var env = await CoreWebView2Environment.CreateAsync(null, userDataDir, envOptions);
            await _webView.EnsureCoreWebView2Async(env);

            var core = _webView.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = true;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = true;
            core.Settings.UserAgent += " HyperCordDesktop/1.0";

            core.PermissionRequested += (_, args) =>
            {
                if (UrlPolicy.IsTrustedAppOrigin(args.Uri))
                {
                    if (args.PermissionKind is CoreWebView2PermissionKind.Microphone
                        or CoreWebView2PermissionKind.Camera
                        or CoreWebView2PermissionKind.Notifications
                        or CoreWebView2PermissionKind.ClipboardRead)
                    {
                        args.State = CoreWebView2PermissionState.Allow;
                    }
                }
            };

            core.NewWindowRequested += (_, args) =>
            {
                var uri = args.Uri ?? "";
                if (!UrlPolicy.IsTrustedAppOrigin(uri))
                {
                    args.Handled = true;
                    OpenExternal(uri);
                }
            };

            core.NavigationStarting += (_, args) =>
            {
                var uri = args.Uri ?? "";
                if (!UrlPolicy.IsAllowedNavigation(uri))
                {
                    args.Cancel = true;
                    OpenExternal(uri);
                }
            };

            core.WebMessageReceived += (_, args) =>
            {
                try
                {
                    using var doc = JsonDocument.Parse(args.WebMessageAsJson);
                    var root = doc.RootElement;
                    if (root.TryGetProperty("type", out var tEl))
                    {
                        var msgType = tEl.GetString();
                        if (msgType == "pip.toggle")
                        {
                            var active = root.TryGetProperty("active", out var actEl) && actEl.ValueKind == JsonValueKind.True;
                            BeginInvoke(() => SetPipMode(active));
                            return;
                        }
                        if (msgType == "notify")
                        {
                            var title = root.TryGetProperty("title", out var ti) ? ti.GetString() ?? "HyperCord" : "HyperCord";
                            var body = root.TryGetProperty("body", out var bo) ? bo.GetString() ?? "" : "";
                            var kind = root.TryGetProperty("kind", out var ki) ? ki.GetString() ?? "message" : "message";

                            if (!Visible || WindowState == FormWindowState.Minimized || !ContainsFocus)
                            {
                                _trayIcon.ShowBalloonTip(
                                    kind == "call" ? 8000 : 4000,
                                    title,
                                    string.IsNullOrWhiteSpace(body) ? "Новое событие в HyperCord" : body,
                                    kind == "call" ? ToolTipIcon.Warning : ToolTipIcon.Info
                                );
                                FlashTaskbar();
                            }
                        }
                    }
                }
                catch
                {
                    // Ignore malformed web messages
                }
            };

            core.Navigate(StartUrl);
        }
        catch (Exception ex)
        {
            MessageBox.Show(
                $"Не удалось запустить WebView2 Runtime.\nУстановите Microsoft Edge WebView2 Runtime.\n\nДетали: {ex.Message}",
                "HyperCord — Ошибка",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error
            );
        }
    }

    private void OnMainFormClosing(object? sender, FormClosingEventArgs e)
    {
        if (!_reallyExiting && e.CloseReason == CloseReason.UserClosing)
        {
            e.Cancel = true;
            Hide();
            _trayIcon.ShowBalloonTip(2000, "HyperCord", "Приложение свёрнуто в трей", ToolTipIcon.None);
        }
        else
        {
            _trayIcon.Visible = false;
        }
    }

    private void SetPipMode(bool active)
    {
        if (active == _isPipMode) return;
        _isPipMode = active;
        if (active)
        {
            _savedWindowState = WindowState;
            _savedBounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            WindowState = FormWindowState.Normal;
            MinimumSize = new Size(340, 220);
            TopMost = true;
            var area = Screen.FromControl(this).WorkingArea;
            int w = 420;
            int h = 280;
            Bounds = new Rectangle(area.Right - w - 20, area.Bottom - h - 20, w, h);
        }
        else
        {
            TopMost = false;
            MinimumSize = new Size(420, 600);
            if (_savedBounds.Width > 0 && _savedBounds.Height > 0)
            {
                Bounds = _savedBounds;
            }
            WindowState = _savedWindowState;
        }
    }

    private void RestoreFromTray()
    {
        Show();
        if (WindowState == FormWindowState.Minimized)
        {
            WindowState = FormWindowState.Normal;
        }
        Activate();
    }

    private void FlashTaskbar()
    {
        try
        {
            var info = new FLASHWINFO
            {
                cbSize = (uint)Marshal.SizeOf<FLASHWINFO>(),
                hwnd = Handle,
                dwFlags = 3 | 12, // FLASHW_ALL | FLASHW_TIMERNOFG
                uCount = 4,
                dwTimeout = 0
            };
            FlashWindowEx(ref info);
        }
        catch
        {
            // Ignore
        }
    }

    private static void OpenExternal(string url)
    {
        if (!UrlPolicy.IsSafeExternalUrl(url))
        {
            return;
        }

        try
        {
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
        }
        catch
        {
            // Ignore
        }
    }

    private static Icon CreateAppIcon()
    {
        using var bmp = new Bitmap(64, 64);
        using (var g = Graphics.FromImage(bmp))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using var bgBrush = new SolidBrush(Color.FromArgb(88, 101, 242)); // #5865F2
            using var path = new GraphicsPath();
            int r = 14;
            path.AddArc(0, 0, r * 2, r * 2, 180, 90);
            path.AddArc(64 - r * 2, 0, r * 2, r * 2, 270, 90);
            path.AddArc(64 - r * 2, 64 - r * 2, r * 2, r * 2, 0, 90);
            path.AddArc(0, 64 - r * 2, r * 2, r * 2, 90, 90);
            path.CloseFigure();
            g.FillPath(bgBrush, path);

            using var whiteBrush = new SolidBrush(Color.White);
            // Stylized "H"
            g.FillRectangle(whiteBrush, 16, 15, 8, 34);
            g.FillRectangle(whiteBrush, 40, 15, 8, 34);
            g.FillRectangle(whiteBrush, 24, 28, 16, 8);
        }
        return Icon.FromHandle(bmp.GetHicon());
    }
}
