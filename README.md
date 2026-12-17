# iphone-use

Control a USB-connected iPhone or iPad from your Mac or a coding agent. iPad support is experimental and hasn't been tested on a physical iPad.

<details>
<summary>Set up Xcode, WebDriverAgent and the Mac app</summary>

Kap is WebDriverAgent with a different name and icon.

1. Open Xcode. Connect your iPhone or iPad over USB, tap **Trust**, and enable **Settings → Privacy & Security → Developer Mode**. Restart and unlock the device.
2. Use Node 24.12 or later. Run these commands from this directory and sign in to Codex with your personal account.

   ```sh
   brew install node@24 libimobiledevice ideviceinstaller
   export PATH="$(brew --prefix node@24)/bin:$PATH"
   npm ci
   npm install -g appium@4.1.0 @openai/codex
   appium driver install xcuitest@13.10.1
   codex login
   appium driver run xcuitest open-wda
   ```

3. In Xcode select **WebDriverAgent → WebDriverAgentRunner → Signing & Capabilities**. Enable automatic signing, choose your team and set a unique bundle ID. Select the **WebDriverAgentRunner** scheme and your device, then **Product → Build For → Testing**.
4. With only that device connected over USB, run

   ```sh
   ./scripts/kap.sh --install
   npm run build
   npm start
   ```

   If prompted, trust the developer profile in **Settings → General → VPN & Device Management**.

</details>

## Agent usage

Run `npm run codex` once, open **iphone-use** and start a new Codex chat. Try “Use iphone-use to open Clock and show the stopwatch.”

Codex controls the device directly through [MCP](skills/iphone-use/SKILL.md). Inspect controls with `iphone_observe`. Use `iphone_batch` for one action or up to 16 ordered steps. Check the result before continuing. Safari DOM reads require **Settings → Apps → Safari → Advanced → Web Inspector**.

Other agents can use the [typed client](examples/client.ts).

```ts
import { call } from './examples/client.ts'

const result = await call('Input.batch', {
  steps: [{ kind: 'launch', app: 'Clock' }, { kind: 'waitTap', label: 'Stopwatch' }],
  after: true,
})
```

## Mac controls

Click the mic to talk, press **⌘L** to type, or click and drag the preview. Drag an edge to resize. **⌘0** resets the size.

Voice and typed instructions use Sol. MCP gives the connected agent requested screen data directly. The preview stays local. Right-click the mic to disable screenshots. Sensitive actions can pause for review on the Mac.
