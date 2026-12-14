# Fjoscam 1.0.10

14 December 2026 · Windows x64. The macOS download remains at 1.0.9.

## Camera controls

- On supported Reolink cameras, tap the focus controls for a small adjustment or hold to repeat. Releasing the button cancels queued repeats.
- Use **Autofocus** for a single adjustment. Enable **Autofocus after pan or tilt** separately for each supported camera to refocus after movement stops. The preference starts off and does not change the camera's permanent autofocus settings.
- TrackMix WiFi gains hybrid zoom using the wide and telephoto views. Manual optical focus remains dependent on the camera's capabilities.
- Improved infrared and spotlight controls and MJPEG playback compatibility.

## Playback and updates

- Bundled go2rtc 1.9.15 and local playback assets. Camera request handling, recovery after interruptions and validation of saved settings have been tightened.
- Fjoscam checks the publisher and timestamp before launching an update and waits for the local video process to stop.
- This Windows installer is unsigned. Windows may show an unknown publisher warning. Check the SHA-256 below before running the installer. A checksum helps detect changes to a file but does not authenticate the publisher.
- Version 1.0.9 can request this update. The stricter check in 1.0.10 requires a signed running application, so the next upgrade from this unsigned build requires a manual installation. Keep your existing profile to retain saved settings.

For available installers and platform versions, see the [download page](https://venes.org/fjoscam/).

## Windows installer verification

The unsigned file `Fjoscam Setup 1.0.10.exe` is 121,934,786 bytes. Its SHA-256 is

```text
a7869c15e29cfe44b2186d4db7a55a56e51c43ac57360ce77d3e9ef2e3bed8dd
```

From the folder containing the download, run the following in PowerShell and compare the full hash.

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath '.\Fjoscam Setup 1.0.10.exe'
```

The Windows build used source commit `b660a35`, Node 22.23.2 and npm 10.9.8. The project owner opted for an unsigned Windows package for this version. The default signed build and the in-app signature checks remain in place. The 1.0.9 differential update plan reproduced the installer byte for byte in a local check. Installation and restart on an existing PC still need a field test.
