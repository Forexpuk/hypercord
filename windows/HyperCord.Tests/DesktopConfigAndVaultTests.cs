using System;
using System.IO;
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
}
