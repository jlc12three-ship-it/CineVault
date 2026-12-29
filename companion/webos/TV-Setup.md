# CineVault on your TV

Update CineVault on the PC that stores your films. In **Settings → Phone & TV streaming**, copy or note the **TV browser address** and the pairing code. Keep your PC and TV on the same home network.

## Use your TV’s browser

1. Open your TV’s browser and enter the TV address from CineVault. The address starts with `http://` and ends with `/tv`.
2. Enter the pairing code shown on the PC.
3. Save the page as a bookmark or add it to Home if your browser offers that option. Open the saved shortcut whenever you want CineVault.

Use the remote’s arrows to move the focus ring, **OK** to select, and **Back** to close the current screen. In the player, use **Left** and **Right** on the timeline to jump 10 seconds. Audio, subtitles, and fullscreen are also available from the playback controls.

Browser features vary by model. For playback on a TV with an incompatible browser, use the Android preview on a compatible Android TV or Google TV device, or connect your PC over HDMI.

## Android TV or Google TV preview

Install `CineVault-Android-Preview.apk` on a device that allows app installation from files. Open CineVault, enter the PC address, and pair with the code from desktop Settings. The app remembers the PC address. Use **Change PC** if the address changes.

## LG webOS Developer Mode preview

The LG preview adds a CineVault tile to the LG Home screen during your Developer Mode session.

1. Follow LG’s [Developer Mode setup](https://webostv.developer.lge.com/develop/getting-started/developer-mode-app) to enable Developer Mode and add your TV to the official webOS CLI on your PC. You will need an LG Developer account and the passphrase shown on your TV. Name the device `cinevault-tv` or substitute your chosen name below.
2. Download `CineVault-LG-TV-Preview.ipk`. In the folder you downloaded it to, run:

   ```sh
   ares-install --device cinevault-tv CineVault-LG-TV-Preview.ipk
   ```

3. Open **CineVault** from LG Home. Enter the PC address, choose **Open CineVault**, and pair with the code shown in desktop Settings. Later launches remember the PC address. Use **Change PC address** to edit it.

LG may remove Developer Mode apps when the session expires. See LG’s [Developer Mode session instructions](https://webostv.developer.lge.com/develop/getting-started/developer-mode-app#extending-developer-mode-time).
