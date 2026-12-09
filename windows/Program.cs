using System;
using System.Threading;
using System.Windows.Forms;

namespace HyperCord;

internal static class Program
{
    [STAThread]
    static void Main()
    {
        using var mutex = new Mutex(true, "HyperCordDesktopSingleInstance", out bool isNew);
        if (!isNew)
        {
            MessageBox.Show(ShellMessages.Get("app.alreadyRunning"), "HyperCord", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }

        ApplicationConfiguration.Initialize();
        Application.Run(new MainForm());
    }
}
