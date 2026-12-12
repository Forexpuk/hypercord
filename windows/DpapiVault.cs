using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

namespace HyperCord;

/// <summary>
/// Windows DPAPI (CryptProtectData / CryptUnprotectData) vault for locally sealing the user's E2EE KEK
/// bound to the current Windows user account without third-party dependencies.
/// </summary>
internal static class DpapiVault
{
    private const uint CryptProtectUiForbidden = 0x1;
    private static readonly byte[] LegacyEntropy = Encoding.UTF8.GetBytes("HyperCord-Windows-DPAPI-KEK-v1");
    private static readonly byte[] V2Magic = Encoding.ASCII.GetBytes("HCDPAPI2");

    [StructLayout(LayoutKind.Sequential)]
    private struct DataBlob
    {
        public int cbData;
        public IntPtr pbData;
    }

    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CryptProtectData(
        ref DataBlob pDataIn,
        string? szDataDescr,
        ref DataBlob pOptionalEntropy,
        IntPtr pvReserved,
        IntPtr pPromptStruct,
        uint dwFlags,
        out DataBlob pDataOut);

    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CryptUnprotectData(
        ref DataBlob pDataIn,
        IntPtr ppszDataDescr,
        ref DataBlob pOptionalEntropy,
        IntPtr pvReserved,
        IntPtr pPromptStruct,
        uint dwFlags,
        out DataBlob pDataOut);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr LocalFree(IntPtr hMem);

    private static string NormalizeOriginKey(string? originKey)
    {
        var normalized = (originKey ?? "").Trim().ToLowerInvariant();
        return string.IsNullOrEmpty(normalized) ? "default" : normalized;
    }

    private static byte[] BuildOriginEntropy(string? originKey)
    {
        return SHA256.HashData(Encoding.UTF8.GetBytes($"HyperCord-Windows-DPAPI-KEK-v2|{NormalizeOriginKey(originKey)}"));
    }

    internal static string VaultFilePath(string originKey, string? vaultDirOverride = null)
    {
        var normalized = NormalizeOriginKey(originKey);
        var hashHex = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(normalized))).ToLowerInvariant();
        var dir = string.IsNullOrWhiteSpace(vaultDirOverride)
            ? Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "HyperCord",
                "Vault")
            : vaultDirOverride;
        Directory.CreateDirectory(dir);
        return Path.Combine(dir, $"kek_{hashHex[..32]}.dpapi");
    }

    // Keep an empty, stable sibling lock file. The operating system releases
    // its exclusive handle on process exit; never unlink the lock on release.
    // All participating writers share this file across processes and sessions.
    private static FileStream OpenMutationLock(string targetPath) =>
        new FileStream(targetPath + ".lock", FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);

    internal static bool SaveSecret(string originKey, string plainText, string? vaultDirOverride = null)
    {
        if (string.IsNullOrEmpty(plainText) || plainText.Length > 256) return false;
        var plainBytes = Encoding.UTF8.GetBytes(plainText);
        var originEntropy = BuildOriginEntropy(originKey);
        try
        {
            var targetPath = VaultFilePath(originKey, vaultDirOverride);
            using var mutationLock = OpenMutationLock(targetPath);
            string? tmpPath = null;
            try
            {
                var protectedBytes = Protect(plainBytes, originEntropy);
                if (protectedBytes is null) return false;
                tmpPath = $"{targetPath}.{Guid.NewGuid():N}.tmp";
                using (var fs = new FileStream(tmpPath, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    fs.Write(V2Magic, 0, V2Magic.Length);
                    fs.Write(protectedBytes, 0, protectedBytes.Length);
                    fs.Flush(flushToDisk: true);
                }
                File.Move(tmpPath, targetPath, overwrite: true);
                tmpPath = null;
                return true;
            }
            finally
            {
                if (tmpPath is not null)
                {
                    try
                    {
                        if (File.Exists(tmpPath)) File.Delete(tmpPath);
                    }
                    catch
                    {
                    }
                }
            }
        }
        catch
        {
            // Contention or an unavailable lock is a failed save, not success.
            return false;
        }
        finally
        {
            Array.Clear(originEntropy);
            Array.Clear(plainBytes);
        }
    }

    internal static string? LoadSecret(string originKey, string? vaultDirOverride = null)
    {
        byte[]? originEntropy = null;
        try
        {
            var path = VaultFilePath(originKey, vaultDirOverride);
            if (!File.Exists(path)) return null;
            var rawBytes = File.ReadAllBytes(path);
            byte[]? plainBytes;
            if (rawBytes.Length >= V2Magic.Length && rawBytes.AsSpan(0, V2Magic.Length).SequenceEqual(V2Magic))
            {
                originEntropy = BuildOriginEntropy(originKey);
                plainBytes = Unprotect(rawBytes[V2Magic.Length..], originEntropy);
            }
            else
            {
                plainBytes = Unprotect(rawBytes, LegacyEntropy);
            }
            if (plainBytes is null) return null;
            try
            {
                return Encoding.UTF8.GetString(plainBytes);
            }
            finally
            {
                Array.Clear(plainBytes);
            }
        }
        catch
        {
            return null;
        }
        finally
        {
            if (originEntropy is not null) Array.Clear(originEntropy);
        }
    }

    internal static bool ClearSecret(string originKey, string? vaultDirOverride = null)
    {
        try
        {
            var path = VaultFilePath(originKey, vaultDirOverride);
            using var mutationLock = OpenMutationLock(path);
            var success = true;

            // Delete the committed vault entry first, but still attempt to remove abandoned
            // temp files if the main path is malformed or locked.
            try
            {
                File.Delete(path);
            }
            catch
            {
                success = false;
            }

            var directory = Path.GetDirectoryName(path);
            if (string.IsNullOrEmpty(directory))
            {
                return false;
            }

            try
            {
                var pattern = $"{Path.GetFileName(path)}.*.tmp";
                foreach (var tempPath in Directory.EnumerateFiles(directory, pattern, SearchOption.TopDirectoryOnly))
                {
                    try
                    {
                        // Active saves hold the temp file with FileShare.None on Windows;
                        // deletion fails and is reported instead of unlinking an in-flight write.
                        File.Delete(tempPath);
                    }
                    catch
                    {
                        success = false;
                    }
                }
            }
            catch
            {
                success = false;
            }

            return success;
        }
        catch
        {
            return false;
        }
    }

    private static byte[]? Protect(byte[] data, byte[] entropy)
    {
        var inBlob = ToBlob(data);
        var entBlob = ToBlob(entropy);
        var outBlob = new DataBlob();
        try
        {
            if (!CryptProtectData(ref inBlob, "HyperCord KEK", ref entBlob, IntPtr.Zero, IntPtr.Zero, CryptProtectUiForbidden, out outBlob))
            {
                return null;
            }
            var result = new byte[outBlob.cbData];
            Marshal.Copy(outBlob.pbData, result, 0, outBlob.cbData);
            return result;
        }
        finally
        {
            FreeBlob(inBlob);
            FreeBlob(entBlob);
            if (outBlob.pbData != IntPtr.Zero) LocalFree(outBlob.pbData);
        }
    }

    private static byte[]? Unprotect(byte[] data, byte[] entropy)
    {
        var inBlob = ToBlob(data);
        var entBlob = ToBlob(entropy);
        var outBlob = new DataBlob();
        try
        {
            if (!CryptUnprotectData(ref inBlob, IntPtr.Zero, ref entBlob, IntPtr.Zero, IntPtr.Zero, CryptProtectUiForbidden, out outBlob))
            {
                return null;
            }
            var result = new byte[outBlob.cbData];
            Marshal.Copy(outBlob.pbData, result, 0, outBlob.cbData);
            return result;
        }
        finally
        {
            FreeBlob(inBlob);
            FreeBlob(entBlob);
            if (outBlob.pbData != IntPtr.Zero)
            {
                ZeroUnmanaged(outBlob.pbData, outBlob.cbData);
                LocalFree(outBlob.pbData);
            }
        }
    }

    private static DataBlob ToBlob(byte[] bytes)
    {
        var ptr = Marshal.AllocHGlobal(bytes.Length);
        Marshal.Copy(bytes, 0, ptr, bytes.Length);
        return new DataBlob { cbData = bytes.Length, pbData = ptr };
    }

    private static void ZeroUnmanaged(IntPtr ptr, int length)
    {
        if (ptr != IntPtr.Zero && length > 0)
        {
            Marshal.Copy(new byte[length], 0, ptr, length);
        }
    }

    private static void FreeBlob(DataBlob blob)
    {
        if (blob.pbData != IntPtr.Zero)
        {
            ZeroUnmanaged(blob.pbData, blob.cbData);
            Marshal.FreeHGlobal(blob.pbData);
        }
    }
}
