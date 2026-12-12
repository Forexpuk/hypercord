# RC9 SFU track metadata recovery

- Recover metadata for exact attached, still-authorized forwarding tracks before a surviving server SDP offer; retain unknown-stream mute and existing wire protocol.
- Verify missing metadata recovery and revoked source/recipient behavior with real WS/Pion regression. Focused WS tests, Manager race tests and go vet pass. Expanded local WS race tests fail during ICE publisher admission, also reproduced on the unchanged predecessor; hosted confirmation and live browser SFU playback remain open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
