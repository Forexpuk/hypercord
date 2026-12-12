using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using HyperCord;
using Xunit;

namespace HyperCord.Tests;

public sealed class DesktopConfigAndVaultTests
{
    [Fact]
    public void SemverComparisonDetectsOnlyNewerVersions()
    {
        Assert.True(UrlPolicy.IsNewerSemver("1.6.1", "1.6.0"));
        Assert.True(UrlPolicy.IsNewerSemver("v2.0.0", "1.9.9"));
        Assert.True(UrlPolicy.IsNewerSemver("1.10.0", "1.9.0"));
        Assert.False(UrlPolicy.IsNewerSemver("1.6.0", "1.6.0"));
        Assert.False(UrlPolicy.IsNewerSemver("1.6.0", "1.6.1+abcdef"));
        Assert.False(UrlPolicy.IsNewerSemver("not-a-version", "1.6.0"));
        Assert.False(UrlPolicy.IsNewerSemver(null, "1.6.0"));
    }

    [Fact]
    public void DesktopConfigPersistsSanitizesAndRecoversFromCorruption()
    {
        var dir = Path.Combine(Path.GetTempPath(), "hc-win-cfg-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            var cfgPath = Path.Combine(dir, "desktop-config.json");

            // Missing file returns clean defaults.
            var defaults = DesktopConfig.LoadFrom(cfgPath);
            Assert.Equal(UrlPolicy.DefaultServerUrl, defaults.ServerUrl);
            Assert.Equal(1280, defaults.WindowWidth);
            Assert.Equal(820, defaults.WindowHeight);

            // Valid custom HTTPS server & bounds round-trip cleanly.
            var custom = new DesktopConfig
            {
                ServerUrl = "https://gazenwagen.nexxrt.com/",
                WindowX = 100,
                WindowY = 120,
                WindowWidth = 1440,
                WindowHeight = 900,
                WindowMaximized = true,
            };
            custom.SaveTo(cfgPath);
            var loaded = DesktopConfig.LoadFrom(cfgPath);
            Assert.Equal("https://gazenwagen.nexxrt.com", loaded.ServerUrl);
            Assert.Equal(100, loaded.WindowX);
            Assert.Equal(1440, loaded.WindowWidth);
            Assert.True(loaded.WindowMaximized);

            // Insecure HTTP server & undersized window bounds get sanitized on load.
            File.WriteAllText(cfgPath, """{"ServerUrl":"http://evil.example","WindowWidth":100,"WindowHeight":50}""");
            var sanitized = DesktopConfig.LoadFrom(cfgPath);
            Assert.Equal(UrlPolicy.DefaultServerUrl, sanitized.ServerUrl);
            Assert.Equal(1280, sanitized.WindowWidth);
            Assert.Equal(820, sanitized.WindowHeight);

            // Corrupt JSON recovers cleanly instead of crashing startup.
            File.WriteAllText(cfgPath, "{corrupt json!!!");
            var recovered = DesktopConfig.LoadFrom(cfgPath);
            Assert.Equal(UrlPolicy.DefaultServerUrl, recovered.ServerUrl);
        }
        finally
        {
            Directory.Delete(dir, true);
        }
    }

    [Fact]
    public void DpapiVaultIsolatesOriginsBySha256AndRoundTripsOnWindows()
    {
        var dir = Path.Combine(Path.GetTempPath(), "hc-win-vault-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            // Regression: origins whose stripped alphanumerics collide ("https://a.b" vs "https://ab") MUST NOT share vault files!
            var p1 = DpapiVault.VaultFilePath("https://a.b", dir);
            var p2 = DpapiVault.VaultFilePath("https://ab", dir);
            Assert.NotEqual(p1, p2);

            // Empty or oversized secrets must be rejected.
            Assert.False(DpapiVault.SaveSecret("https://hc.nexxrt.com", "", dir));
            Assert.False(DpapiVault.SaveSecret("https://hc.nexxrt.com", new string('A', 257), dir));

            if (!OperatingSystem.IsWindows())
            {
                return;
            }

            const string syntheticKekA = "synthetic-test-kek-origin-a-0123456789";
            const string syntheticKekB = "synthetic-test-kek-origin-b-9876543210";

            Assert.True(DpapiVault.SaveSecret("https://a.b", syntheticKekA, dir));
            Assert.True(DpapiVault.SaveSecret("https://ab", syntheticKekB, dir));
            Assert.Equal(syntheticKekA, DpapiVault.LoadSecret("https://a.b", dir));
            Assert.Equal(syntheticKekB, DpapiVault.LoadSecret("https://ab", dir));

            // On-disk DPAPI blob must NEVER contain plaintext secret!
            var rawOnDisk = File.ReadAllText(p1);
            Assert.DoesNotContain(syntheticKekA, rawOnDisk);

            // Tampering DPAPI ciphertext must fail closed (return null).
            var bytes = File.ReadAllBytes(p1);
            bytes[^1] ^= 0xff;
            File.WriteAllBytes(p1, bytes);
            Assert.Null(DpapiVault.LoadSecret("https://a.b", dir));

            // ClearSecret removes vault file and reports true.
            Assert.True(DpapiVault.ClearSecret("https://ab", dir));
            Assert.Null(DpapiVault.LoadSecret("https://ab", dir));
        }
        finally
        {
            Directory.Delete(dir, true);
        }
    }


    [Fact]
    public void DpapiVaultMutationLockIsOriginScopedAndReusable()
    {
        var dir = Path.Combine(Path.GetTempPath(), "hc-win-vault-coordination-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            const string origin = "https://coordination.example";
            const string otherOrigin = "https://other.example";
            var path = DpapiVault.VaultFilePath(origin, dir);
            var lockPath = path + ".lock";
            using (var held = new FileStream(lockPath, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None))
            {
                Assert.False(DpapiVault.ClearSecret(origin, dir));
                Assert.True(DpapiVault.ClearSecret(otherOrigin, dir));
                if (OperatingSystem.IsWindows())
                {
                    Assert.False(DpapiVault.SaveSecret(origin, "synthetic-coordination-value", dir));
                    Assert.True(DpapiVault.SaveSecret(otherOrigin, "synthetic-independent-value", dir));
                    Assert.Equal("synthetic-independent-value", DpapiVault.LoadSecret(otherOrigin, dir));
                }
            }
            Assert.True(DpapiVault.ClearSecret(origin, dir));
            Assert.True(File.Exists(lockPath));
            Assert.Equal(0L, new FileInfo(lockPath).Length);
            if (OperatingSystem.IsWindows())
            {
                Assert.True(DpapiVault.SaveSecret(origin, "synthetic-coordination-value", dir));
                Assert.Equal("synthetic-coordination-value", DpapiVault.LoadSecret(origin, dir));
                Assert.True(DpapiVault.ClearSecret(origin, dir));
                Assert.Null(DpapiVault.LoadSecret(origin, dir));
            }
        }
        finally
        {
            Directory.Delete(dir, true);
        }
    }

    [Fact]
    public async Task DpapiVaultCoordinatesWithIndependentWindowsProcess()
    {
        if (!OperatingSystem.IsWindows())
        {
            return;
        }

        var dir = Path.Combine(Path.GetTempPath(), "hc-win-vault-process-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            const string origin = "https://process-coordination.example";
            const string value = "synthetic-process-coordination-value";
            var path = DpapiVault.VaultFilePath(origin, dir);
            var start = new ProcessStartInfo
            {
                FileName = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System),
                    "WindowsPowerShell", "v1.0", "powershell.exe"),
                UseShellExecute = false,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true,
            };
            start.ArgumentList.Add("-NoProfile");
            start.ArgumentList.Add("-NonInteractive");
            start.ArgumentList.Add("-Command");
            start.ArgumentList.Add("""
                $ErrorActionPreference = 'Stop'
                $stream = [System.IO.File]::Open($env:HC_TEST_COORDINATION_FILE,
                    [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
                try {
                    [Console]::WriteLine('ready')
                    [Console]::Out.Flush()
                    if ([Console]::ReadLine() -ne 'release') { exit 2 }
                } finally { $stream.Dispose() }
                """);
            start.Environment["HC_TEST_COORDINATION_FILE"] = path + ".lock";

            using var child = Process.Start(start) ?? throw new InvalidOperationException("Could not start coordination fixture");
            var deadline = TimeSpan.FromSeconds(15);
            try
            {
                Assert.Equal("ready", await child.StandardOutput.ReadLineAsync().WaitAsync(deadline));
                Assert.False(DpapiVault.SaveSecret(origin, value, dir));
                Assert.False(DpapiVault.ClearSecret(origin, dir));
                await child.StandardInput.WriteLineAsync("release");
                await child.StandardInput.FlushAsync();
                await child.WaitForExitAsync().WaitAsync(deadline);
                Assert.Equal(0, child.ExitCode);
            }
            finally
            {
                if (!child.HasExited)
                {
                    child.Kill(entireProcessTree: true);
                    await child.WaitForExitAsync().WaitAsync(deadline);
                }
            }

            Assert.True(DpapiVault.SaveSecret(origin, value, dir));
            Assert.Equal(value, DpapiVault.LoadSecret(origin, dir));
            Assert.True(DpapiVault.ClearSecret(origin, dir));
            Assert.Null(DpapiVault.LoadSecret(origin, dir));
        }
        finally
        {
            Directory.Delete(dir, true);
        }
    }

    [Fact]
    public void DpapiVaultClearReportsFailureWhenVaultPathIsDirectory()
    {
        var dir = Path.Combine(Path.GetTempPath(), "hc-win-vault-clear-dir-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            const string origin = "https://clear-directory.example";
            var path = DpapiVault.VaultFilePath(origin, dir);
            Directory.CreateDirectory(path);

            // File.Exists returns false for a directory; ClearSecret must not mistake that for successful deletion.
            Assert.False(File.Exists(path));
            Assert.False(DpapiVault.ClearSecret(origin, dir));
            Assert.True(Directory.Exists(path));
        }
        finally
        {
            Directory.Delete(dir, true);
        }
    }

    [Fact]
    public void DpapiVaultReadsLegacyV1WithoutSilentRewriteAndWritesV2OnExplicitSave()
    {
        if (!OperatingSystem.IsWindows())
        {
            return;
        }

        var dir = Path.Combine(Path.GetTempPath(), "hc-win-vault-legacy-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            const string origin = "https://legacy-v1.example";
            const string legacyKek = "synthetic-legacy-kek-0123456789";
            const string replacementKek = "synthetic-v2-kek-9876543210";
            var path = DpapiVault.VaultFilePath(origin, dir);
            var legacyBlob = CreateLegacyDpapiBlob(legacyKek);
            File.WriteAllBytes(path, legacyBlob);

            Assert.Equal(legacyKek, DpapiVault.LoadSecret(origin, dir));
            Assert.Equal(legacyBlob, File.ReadAllBytes(path));

            Assert.True(DpapiVault.SaveSecret(origin, replacementKek, dir));
            var stored = File.ReadAllBytes(path);
            Assert.True(stored.Length > 8);
            Assert.Equal("HCDPAPI2", Encoding.ASCII.GetString(stored, 0, 8));
            Assert.Equal(replacementKek, DpapiVault.LoadSecret(origin, dir));
        }
        finally
        {
            Directory.Delete(dir, true);
        }
    }

    [Fact]
    public void DpapiVaultClearRemovesOrphanedTempFilesWithoutTouchingOtherOrigins()
    {
        if (!OperatingSystem.IsWindows())
        {
            return;
        }

        var dir = Path.Combine(Path.GetTempPath(), "hc-win-vault-clear-stale-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            const string origin = "https://clear-stale.example";
            const string otherOrigin = "https://preserve-other.example";
            var vaultPath = DpapiVault.VaultFilePath(origin, dir);
            var otherVaultPath = DpapiVault.VaultFilePath(otherOrigin, dir);
            var staleTempPath = vaultPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
            var otherTempPath = otherVaultPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
            File.WriteAllBytes(staleTempPath, new byte[] { 1, 2, 3, 4 });
            File.WriteAllBytes(otherTempPath, new byte[] { 5, 6, 7, 8 });

            Assert.True(DpapiVault.ClearSecret(origin, dir));
            Assert.False(File.Exists(staleTempPath));
            Assert.True(File.Exists(otherTempPath));
        }
        finally
        {
            Directory.Delete(dir, true);
        }
    }

    [Fact]
    public void DpapiVaultClearReportsFailureForLockedTempFileAndCanRetry()
    {
        if (!OperatingSystem.IsWindows())
        {
            return;
        }

        var dir = Path.Combine(Path.GetTempPath(), "hc-win-vault-clear-locked-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            const string origin = "https://clear-locked-temp.example";
            var vaultPath = DpapiVault.VaultFilePath(origin, dir);
            var tempPath = vaultPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
            File.WriteAllBytes(tempPath, new byte[] { 9, 8, 7, 6 });

            using (var locked = new FileStream(tempPath, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
            {
                Assert.False(DpapiVault.ClearSecret(origin, dir));
                Assert.True(File.Exists(tempPath));
            }

            Assert.True(DpapiVault.ClearSecret(origin, dir));
            Assert.False(File.Exists(tempPath));
        }
        finally
        {
            Directory.Delete(dir, true);
        }
    }

    [Fact]
    public void DpapiVaultRejectsCrossOriginBlobSubstitutionAndReportsClearFailureOnWindows()
    {
        if (!OperatingSystem.IsWindows())
        {
            return;
        }

        var dir = Path.Combine(Path.GetTempPath(), "hc-win-vault-v2-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            const string originA = "https://origin-a.example";
            const string originB = "https://origin-b.example";
            const string syntheticKek = "synthetic-test-kek-origin-bound-123456";

            Assert.True(DpapiVault.SaveSecret(originA, syntheticKek, dir));
            Assert.True(DpapiVault.SaveSecret(originA, syntheticKek + "-updated", dir));
            Assert.Equal(syntheticKek + "-updated", DpapiVault.LoadSecret(originA, dir));
            Assert.Empty(Directory.GetFiles(dir, "*.tmp"));

            // Copying origin A's protected blob into origin B's vault slot must fail closed.
            var pathA = DpapiVault.VaultFilePath(originA, dir);
            var pathB = DpapiVault.VaultFilePath(originB, dir);
            File.Copy(pathA, pathB, overwrite: true);
            Assert.Null(DpapiVault.LoadSecret(originB, dir));

            // Exclusive lock prevents File.Delete -> ClearSecret must return false instead of claiming success.
            using (var lockStream = new FileStream(pathA, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
            {
                Assert.False(DpapiVault.ClearSecret(originA, dir));
            }
            Assert.True(File.Exists(pathA));

            // Once unlocked, ClearSecret succeeds and subsequent clears remain idempotent.
            Assert.True(DpapiVault.ClearSecret(originA, dir));
            Assert.False(File.Exists(pathA));
            Assert.True(DpapiVault.ClearSecret(originA, dir));
        }
        finally
        {
            Directory.Delete(dir, true);
        }
    }


    private const uint TestCryptProtectUiForbidden = 0x1;
    private const string LegacyDpapiEntropy = "HyperCord-Windows-DPAPI-KEK-v1";

    [StructLayout(LayoutKind.Sequential)]
    private struct TestDataBlob
    {
        public int cbData;
        public IntPtr pbData;
    }

    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CryptProtectData(
        ref TestDataBlob pDataIn,
        string? szDataDescr,
        ref TestDataBlob pOptionalEntropy,
        IntPtr pvReserved,
        IntPtr pPromptStruct,
        uint dwFlags,
        out TestDataBlob pDataOut);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr LocalFree(IntPtr hMem);

    private static byte[] CreateLegacyDpapiBlob(string plainText)
    {
        var plainBytes = Encoding.UTF8.GetBytes(plainText);
        var entropyBytes = Encoding.UTF8.GetBytes(LegacyDpapiEntropy);
        var input = new TestDataBlob();
        var entropy = new TestDataBlob();
        var output = new TestDataBlob();
        try
        {
            input = AllocateTestBlob(plainBytes);
            entropy = AllocateTestBlob(entropyBytes);
            if (!CryptProtectData(
                    ref input,
                    "HyperCord KEK",
                    ref entropy,
                    IntPtr.Zero,
                    IntPtr.Zero,
                    TestCryptProtectUiForbidden,
                    out output))
            {
                throw new Win32Exception(Marshal.GetLastWin32Error());
            }

            var result = new byte[output.cbData];
            Marshal.Copy(output.pbData, result, 0, output.cbData);
            return result;
        }
        finally
        {
            FreeTestBlob(input);
            FreeTestBlob(entropy);
            if (output.pbData != IntPtr.Zero)
            {
                LocalFree(output.pbData);
            }
            Array.Clear(plainBytes);
            Array.Clear(entropyBytes);
        }
    }

    private static TestDataBlob AllocateTestBlob(byte[] bytes)
    {
        var pointer = Marshal.AllocHGlobal(bytes.Length);
        try
        {
            Marshal.Copy(bytes, 0, pointer, bytes.Length);
            return new TestDataBlob { cbData = bytes.Length, pbData = pointer };
        }
        catch
        {
            Marshal.FreeHGlobal(pointer);
            throw;
        }
    }

    private static void FreeTestBlob(TestDataBlob blob)
    {
        if (blob.pbData == IntPtr.Zero) return;
        if (blob.cbData > 0)
        {
            Marshal.Copy(new byte[blob.cbData], 0, blob.pbData, blob.cbData);
        }
        Marshal.FreeHGlobal(blob.pbData);
    }

}
