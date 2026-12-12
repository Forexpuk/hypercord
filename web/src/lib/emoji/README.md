# Unicode Emoji 15.1 catalog

`emoji-15.1.json` is third-party Unicode data, not first-party HyperCord material. It contains the fully-qualified sequences and English names from https://www.unicode.org/Public/emoji/15.1/emoji-test.txt, copyright © 2023 Unicode, Inc., independently licensed under the Unicode licence shipped at [public/emoji/LICENSE.txt](../../../public/emoji/LICENSE.txt). No reference HTML or artwork is included.

Source SHA-256: `d876ee249aa28eaa76cfa6dfaa702847a8d13b062aa488d465d0395ee8137ed9`.

Generated JSON SHA-256: `161af72563a4359c6fc5fe4fc9c88f43d99d9c593869b1a95e18a2445b1d988b`.

To reproduce, download that exact version, verify its hash, preserve the order of its group headings and entries (including empty Component), extract the emoji and English name from each fully-qualified record, and serialize a group-to-pairs JSON object with UTF-8 characters, compact separators and a trailing newline. The result is checked against the approved RC9 reference (3,773 unique entries); see catalog tests. The picker loads the data only on first use. The existing msg.react UTF-8 limit is 32 bytes, so 95 entries are composer-only. Do not silently change the catalog version or server contract.
