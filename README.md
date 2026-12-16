# iphone-use

Control a USB-connected iPhone by voice, text, or mouse from a floating Mac panel. Kap is WebDriverAgent renamed.

## Setup

1. Install Xcode, open it once, and select it under **Settings → Locations → Command Line Tools**. Connect an unlocked iPhone by USB, tap **Trust**, then enable **Settings → Privacy & Security → Developer Mode** and restart the phone.
2. In Terminal, from this directory, run

   ```sh
   brew install node@24 libimobiledevice ideviceinstaller
   export PATH="$(brew --prefix node@24)/bin:$PATH"
   npm install -g appium@4.1.0 @openai/codex
   appium driver install xcuitest@13.10.1
   codex login
   appium driver run xcuitest open-wda
   ```

   Use a personal ChatGPT login. The app uses Codex dictation and GPT-6.2 Sol.
3. In Xcode, select the **WebDriverAgent** project and **WebDriverAgentRunner** target. Under **Signing & Capabilities**, enable automatic signing, select your team and enter a unique bundle ID. Select the **WebDriverAgentRunner** scheme and your iPhone. Choose **Product → Build For → Testing**.
4. Keep only that phone connected. Run

   ```sh
   ./scripts/kap.sh --install
   npm run build
   npm start
   ```

5. If prompted, trust your developer profile under **Settings → General → VPN & Device Management** on iPhone. Open **iphone-use** and allow microphone access on the Mac.

Click the mic to start or stop, hold it for one instruction, or press **⌘L** to type. Right-click the mic to disable on-demand screenshots. Voice clips, instructions, filtered controls and requested screenshots go to Codex. The live preview stays local.

Run `npm test` for offline checks. With the app open, `npm run repl` controls the phone locally.

With the panel open and phone unlocked, run `node tests/live/tasks.mjs --run-on-phone clock calculator`. Other groups include `store`, `safari`, `notes`, `reminders` and `pages`. These control your phone. Start `pages` with Kap visible on page one. It moves Kap to page two and back.

For Safari DOM reads, enable **Settings → Apps → Safari → Advanced → Web Inspector** on iPhone. With example.org visible in Safari, run `node tests/live/tasks.mjs --run-on-phone dom`.
