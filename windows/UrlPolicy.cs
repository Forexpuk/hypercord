using System;

namespace HyperCord;

internal static class UrlPolicy
{
    private const string TrustedHost = "hc.nexxrt.com";

    internal static bool IsTrustedAppOrigin(string? value)
    {
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri))
        {
            return false;
        }

        return uri.Scheme.Equals(Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase)
            && uri.IdnHost.Equals(TrustedHost, StringComparison.OrdinalIgnoreCase)
            && uri.Port == 443
            && string.IsNullOrEmpty(uri.UserInfo);
    }

    internal static bool IsAllowedNavigation(string? value)
    {
        if (IsTrustedAppOrigin(value))
        {
            return true;
        }

        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri))
        {
            return false;
        }

        if (uri.Scheme.Equals("about", StringComparison.OrdinalIgnoreCase))
        {
            return uri.AbsoluteUri.Equals("about:blank", StringComparison.OrdinalIgnoreCase);
        }

        if (!uri.Scheme.Equals("blob", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        // A blob URL inherits the origin embedded immediately after "blob:".
        // Do not trust arbitrary blob: URLs or opaque/null origins.
        var embeddedOrigin = value!["blob:".Length..];
        return IsTrustedAppOrigin(embeddedOrigin);
    }

    internal static bool IsSafeExternalUrl(string? value)
    {
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri))
        {
            return false;
        }

        return (uri.Scheme.Equals(Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase)
                || uri.Scheme.Equals(Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase))
            && !string.IsNullOrEmpty(uri.Host)
            && string.IsNullOrEmpty(uri.UserInfo);
    }
}
