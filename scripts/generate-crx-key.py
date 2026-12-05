#!/usr/bin/env python3
"""
Generate a permanent 2048-bit RSA CRX3 signing key (crx3.pem) and print its
deterministic 32-character Chromium Extension ID.

Usage:
  python3 scripts/generate-crx-key.py [output_path]

Then add the contents of crx3.pem as the GitHub Actions repository secret:
  CRX_PRIVATE_KEY
so .github/workflows/release.yml automatically signs antigravity-slideout.crx
and publishes updates.xml + version.json (hasCrx: true) on every push to main.
"""

import hashlib
import subprocess
import sys
from pathlib import Path


def main():
    out_path = Path(sys.argv[1] if len(sys.argv) > 1 else "crx3.pem")
    if out_path.exists():
        print(f"Key already exists at {out_path}; reusing it.")
    else:
        subprocess.run(["openssl", "genrsa", "-out", str(out_path), "2048"], check=True)
        print(f"Generated 2048-bit RSA key: {out_path}")

    pub_der = subprocess.check_output(
        ["openssl", "rsa", "-in", str(out_path), "-pubout", "-outform", "DER"],
        stderr=subprocess.DEVNULL,
    )
    digest = hashlib.sha256(pub_der).hexdigest()[:32]
    ext_id = "".join(chr(ord("a") + int(c, 16)) for c in digest)

    print(f"Permanent Chromium Extension ID: {ext_id}")
    print("\nNext step:")
    print("  1. Copy the full contents of", out_path)
    print("  2. GitHub Repo -> Settings -> Secrets and variables -> Actions -> New repository secret")
    print("  3. Name: CRX_PRIVATE_KEY")
    print("  4. Push any commit to main -> CI will publish antigravity-slideout.crx + updates.xml!")


if __name__ == "__main__":
    main()
