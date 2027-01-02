# CineVault on your TV

Update CineVault on the PC that stores your films and connect both devices to the same home network. Keep the PC awake. Enable **Stream before Windows sign-in** in **Settings → Phone & TV streaming** and approve the Windows prompt to share local drives before signing in. Use the same settings page to find your TV's pairing code. A paired TV keeps trying while the PC restarts.

## Android TV or Google TV preview

1. Install `CineVault-Android-Preview.apk` on a device that supports installing apps from files.
2. Open CineVault and select your PC when it appears. Enter the pairing code to open your library.
3. Open the CineVault tile to reconnect next time. Use **Change PC** to select another server.

## LG webOS Developer Mode preview

The LG preview adds a CineVault tile to the LG Home screen during your Developer Mode session.

1. Follow LG’s [Developer Mode setup](https://webostv.developer.lge.com/develop/getting-started/developer-mode-app) to enable Developer Mode and add your TV to the official webOS CLI on your PC. You will need an LG Developer account and the passphrase shown on your TV. Name the device `cinevault-tv` or substitute your chosen name below.
2. Download `CineVault-LG-TV-Preview.ipk`. In the folder you downloaded it to, run:

   ```sh
   ares-install --device cinevault-tv CineVault-LG-TV-Preview.ipk
   ```

3. Open **CineVault** from LG Home, select your PC and enter the pairing code. Later launches find your saved PC automatically. Use **Find PCs** to refresh the list.

LG may remove Developer Mode apps when the session expires. See LG’s [Developer Mode session instructions](https://webostv.developer.lge.com/develop/getting-started/developer-mode-app#extending-developer-mode-time).

## TV browser

Open **TV browser address and phone pairing** in CineVault Settings. Enter the TV address in your TV browser and pair with the code. Bookmark the page for later.

Use your remote’s arrows to move the focus, **OK** to select, and **Back** to close the current screen. In the player, use **Left** and **Right** on the timeline to jump 10 seconds.

## If the PC doesn’t appear

Open CineVault on your PC and check that both devices use the same home network. Guest networks and access-point isolation can block discovery. Use **Find PCs** to try again. The app’s **Enter address** option and the TV browser address are available when discovery is blocked. A new IP address may require pairing again.


## When the PC gets a different address

Update CineVault on the PC and install the current TV app over your existing
copy. Open CineVault on the TV once while it can still reach the PC at the old
address. It saves the existing pairing for future network changes. If your
router changes the address after that, the TV app finds the same PC and
reconnects automatically. Browser bookmarks still use their original address.
