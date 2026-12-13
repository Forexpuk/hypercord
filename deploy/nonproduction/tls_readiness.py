#!/usr/bin/env python3
"""Verify approved HTTPS hostnames with system trust and observe TLS expiry."""
import datetime
import json
import socket
import ssl
import sys
import time

from media_plan import CONTOURS, dns_name
from operations_readiness import operations_directory
from rollout import Refusal, private_record


def validate(config):
    if (set(config) != {"schema", "hostnames", "min_remaining_seconds"}
            or type(config["schema"]) is not int or config["schema"] != 1
            or type(config["min_remaining_seconds"]) is not int
            or not 1 <= config["min_remaining_seconds"] <= 365 * 86400
            or not isinstance(config["hostnames"], dict)
            or set(config["hostnames"]) != set(CONTOURS)):
        raise Refusal("Invalid TLS monitoring policy")
    for hostname in config["hostnames"].values():
        dns_name(hostname, "hostname")
    if len(set(config["hostnames"].values())) != len(CONTOURS):
        raise Refusal("Shared TLS hostname")
    return config


def probe(hostname, min_remaining_seconds, *, context=None, dial=socket.create_connection):
    # No custom trust store, alternate address, proxy or port in the CLI.
    # Dependency injection is used only by the disposable loopback test.
    if context is None:
        context = ssl.create_default_context()
    if not context.check_hostname or context.verify_mode != ssl.CERT_REQUIRED:
        raise Refusal("TLS peer verification is required")
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    try:
        with dial((hostname, 443), timeout=5) as connection:
            with context.wrap_socket(connection, server_hostname=hostname) as tls:
                certificate = tls.getpeercert()
                expiry = ssl.cert_time_to_seconds(certificate["notAfter"])
                remaining = int(expiry - time.time())
                if remaining < 0:
                    return {"status": "certificate_invalid"}
                return {"status": "pass" if remaining >= min_remaining_seconds else "expiring",
                        "remaining_seconds": remaining}
    except ssl.SSLCertVerificationError:
        return {"status": "certificate_invalid"}
    except ssl.SSLError:
        return {"status": "tls_failed"}
    except (OSError, ValueError, KeyError):
        return {"status": "unavailable"}


def main():
    if len(sys.argv) != 1:
        raise Refusal("Unexpected TLS monitor arguments")
    config = validate(private_record(operations_directory() / "tls.json"))
    observations = {name: probe(config["hostnames"][name], config["min_remaining_seconds"])
                    for name in CONTOURS}
    status = "pass" if all(value["status"] == "pass" for value in observations.values()) else "attention"
    print(json.dumps({"schema": 1, "scope": "tls_peer_certificate",
                      "observed_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                      "contours": observations, "status": status}, sort_keys=True))
    return 0 if status == "pass" else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (Refusal, ValueError, OSError, TypeError, KeyError):
        print("TLS snapshot unavailable: invalid or missing trusted configuration", file=sys.stderr)
        sys.exit(2)
