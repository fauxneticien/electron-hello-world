# electron-hello-world

The smallest Electron app that can update itself from GitHub Releases (macOS, Apple Silicon).

## The files

| File | What it does |
|---|---|
| `main.js` | Main process. Opens the window and asks `electron-updater` to check GitHub. When an update has downloaded, it tells the page. |
| `preload.js` | The bridge. The page can't use Node or Electron APIs, so this exposes only what the page needs: `updater.onDownloaded()`, `ready()` and `install()`, `project.state()`, `create()`, `choose()`, `openRecent()` and `forget()`, `items.list()` and `items.add()`, `media.choose()` and `media.drop()`, `extensions.list()`, `install()`, `remove()`, `run()`, `exportItems()` and `stop()`, `recordings.unfinished()`, `keep()` and `remove()`, and the Electron and Chromium `versions`. |
| `app-protocol.js` | Serves the files in `page/` as `app://hello/…`, so the page can't read other files on the computer the way a `file://` page can. |
| `project.js`, `page/project.js` | A project: a folder with `<name>.hello` and `recordings/`. Creates and opens them. See [Projects](#projects). |
| `database.js` | A project's SQLite database, using the `node:sqlite` module built into Electron. Upgrades older ones, after making a copy. |
| `state.js` | The list of recent projects, in `state.json` in the app's data folder (`~/Library/Application Support/electron-hello-world`). |
| `media.js`, `range.js` | Linked audio and video. The page asks for `/media/<id>`, and `app-protocol.js` finds the file and sends the part the player wants, which is what makes seeking work. Files are linked where they are, never copied or changed. |
| `extensions.js`, `extensions/`, `page/extensions.js` | Finds extensions, checks their `package.json`, and shows a button for each. See [Writing an extension](#writing-an-extension). |
| `install.js` | Installs an extension from a GitHub release, and removes it. |
| `sandbox.js` | Runs an extension in a hidden window of its own, without access to Node, files or the network. |
| `recorder.js`, `recorder-preload.js`, `page/recorder.*`, `page/collector.js` | The window that records from the microphone. Only this window may use it. |
| `recordings.js`, `page/recordings.js` | Where recordings are saved (`recordings/` in the project's folder), and getting back those that a crash or quitting interrupted. |
| `extension-api.mjs` | What extensions can ask the app for: `app.readAudio()` and `app.recordAudio()`. Uses [Mediabunny](https://mediabunny.dev) to decode audio, inside the sandbox. |
| `schemes.js` | Registers the app's own kinds of address, `app://` and `extension://`. |
| `ipc.js`, `page/unwrap.js` | The two ends of a call from the page: replies travel as `{ value }` or `{ error }`, so errors keep their message and code. |
| `page/items.js` | Lists the items in the database, with a player for each linked file, and adds new ones. |
| `page/index.html`, `page/update.js` | The page. A heading and a hidden button that appears when an update is ready. |
| `page/checks.js` | Fills a table with what the page is allowed to do: storage, workers, shared memory. `module.js` and `worker.js` are only there to be loaded by it. |
| `package.json` | Dependencies, the app's `version`, and the `build` section that tells `electron-builder` how to package and where to publish. |
| `build/project.icns`, `build/project.svg` | The icon of project files, and the drawing it's made from. |
| `build/entitlements.mac.plist` | What the signed app may do on macOS, such as use the microphone. |
| `.github/workflows/release.yml` | Builds, signs, and publishes a release whenever you push a `v*` tag. |

## Projects

```
Gumatj/
  Gumatj.hello      the database: double-click to open
  recordings/       made in the app, as ordinary WAV files
```

**Move or back up the whole folder,** not just the `.hello` file, or the recordings stay behind. Close the project first. Files you add are linked where they are: those inside the folder move along with it, others are found only on the same computer.

Don't keep an open project in iCloud, Dropbox or on a network drive. They can copy the database halfway through a change, and that copy may be damaged.

One project is open at a time, and starting the app again hands over to the copy that's already running. Items from versions before projects are listed as "Earlier items", and stay in the app's data folder.

Before a newer version of the app upgrades a project, it puts a copy of the database next to it, such as `Gumatj.hello.version-2.backup`.

## Writing an extension

An extension is a folder with a `package.json` and some JavaScript. It can turn the list of items, and their audio, into a text file, or get a button that runs it, for example to make recordings. [`extensions/csv-export`](extensions/csv-export) is an example.

```json
{
  "name": "names-only",
  "label": "Names",
  "version": "1.0.0",
  "api": 1,
  "type": "module",
  "main": "index.js",
  "hooks": { "export": { "fileExtension": "txt" } }
}
```

```js
// index.js
export async function exportItems (items) {
  // each item: { id, name, created, files: ['recording.wav'] }
  return items.map((item) => item.name).join('\n')
}
```

`api` is the version of what extensions receive and how they're called. It goes up when a change would break them, so the app can say why an old one doesn't work.

**While you're writing it,** put the folder, or a link to it, in `~/Library/Application Support/electron-hello-world/extensions` and restart the app. An "Export as Names…" button appears. The app asks where to save the text and writes the file.

**To share it,** put it in a public GitHub repo, create a release, and attach `package.json` and `index.js` to it as separate files. If there are more, list them in `package.json` as `"files": ["words.js"]` and attach those too. Folders aren't supported, and the total can be up to 50 MB. Others paste the repo's link under "Extensions" in the app. Pasting it again installs the latest release.

### Reading audio

Add `"permissions": ["media"]` to `package.json`. The app tells people about it before they install. Then use the second thing `exportItems` receives:

```js
export async function exportItems (items, app) {
  // each item also has: media: [{ id, name, kind: 'audio' or 'video' }]
  const { sampleRate, duration, channels } = await app.readAudio(items[0].media[0].id, { start: 10, end: 40 })
  // channels[0] is a Float32Array of samples from -1 to 1
}
```

Times are in seconds. It works for every format the app can play, reads only the part you ask for, and gives at most 10 minutes at a time. It fails if the file is missing or has no sound, so catch errors for each file. [`extensions/loudness`](extensions/loudness) is an example.

### Recording

An extension can't use the microphone, but it can ask for a recording. The app opens its recorder, and the person records, listens back, and keeps or cancels it. A kept recording becomes a new item.

Add `"permissions": ["record"]` and `"hooks": { "action": {} }` to `package.json`. The app then shows a button with the extension's label, which calls `run`:

```js
export async function run (items, app) {
  const id = await app.recordAudio({ prompt: 'ŋá' }) // null if they cancelled
  if (!id) return 'Nothing recorded'
  const { duration } = await app.readAudio(id) // allowed without "media"
  return `Recorded ${duration.toFixed(1)} seconds` // shown to the person
}
```

The time limit doesn't count while the recorder is open. [`extensions/word-list`](extensions/word-list) is an example.

### What extensions can't do

Extensions are isolated. The code runs in a [web worker](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API), so it can use JavaScript, WebAssembly and WebGPU, but:

- **no Node, files, network or microphone.** It gets the items, and audio if it has permission, and returns text.
- **no npm packages by name.** It can only import its own files, so bundle anything else into them.
- **30 seconds without asking the app for anything,** and it's stopped. People can also press Stop.

What it writes with `console.log` appears in the terminal the app was started from. After changing `package.json`, restart the app. Changes to the code are picked up on the next export.

## How an update reaches the app

`"provider": "github"` in `build.publish` is built into both `electron-builder` (which uploads) and `electron-updater` (which downloads). No plugin is needed.

1. `electron-builder` copies `build.publish` into the app as `Hello.app/Contents/Resources/app-update.yml`. That file is how the installed app knows which repo to check.
2. When it publishes, it uploads to the release for `v<version>`: the `.dmg` (for people downloading the app), the `.zip` (what the updater downloads), `.blockmap` files (for partial downloads), and `latest-mac.yml` (the version number plus a sha512 of the zip).
3. When the app starts, and every 90 minutes after that, `autoUpdater.checkForUpdates()` fetches `latest-mac.yml` from the **latest non-draft release** and compares its version with `app.getVersion()`.
4. If the release is newer, it downloads the zip, checks the sha512, and emits `update-downloaded`, which makes the button appear.
5. When you click the button (not while the recorder is open, because installing closes it), `quitAndInstall()` hands the zip to **Squirrel.Mac**, the macOS update installer built into Electron. Its helper, ShipIt, checks that the new app is **signed with the same certificate** as the running app, replaces the bundle, and relaunches.

Step 5 is the only step that needs a certificate. Apple doesn't take part in it, so a self-signed certificate is enough to test updates on your own Mac.

> **Version numbers come from `package.json`, never from the git tag.** The tag only starts the workflow. If you push `v0.0.2` while package.json still says `0.0.1`, electron-builder publishes to the **v0.0.1** release and overwrites its files. Always bump the version with `npm version`, which updates package.json and package-lock.json, commits, and creates a matching tag in one step. Don't edit `"version"` by hand.

> The app checks only once, at launch (`main.js`). After publishing a release, quit the installed app (⌘Q) and open it again.

---

## Part 1: Run it locally

```sh
npm install
npm test             # all tests; in the background, with a tone instead of the microphone
npm start            # dev mode: the updater skips itself ("application is not packed")
npm run dist -- --publish never   # builds dist/Hello-<version>-arm64.dmg and .zip without uploading
```

## Part 2: Signing

Squirrel.Mac only installs an update if **both** the installed app and the update are signed with the same certificate. An unsigned build can find and download updates, but clicking the button does nothing. So set up signing **before** the release you plan to install and update from.

There are two options:

| | Self-signed (2a) | Apple Developer ID (2b) |
|---|---|---|
| Cost | Free | $99/year Apple Developer Program |
| Updates install | Yes | Yes |
| First launch | Blocked until you click "Open Anyway" | Opens normally (once notarized) |
| Works for other people | No | Yes |

### 2a. Self-signed certificate (free, for testing on your own Mac)

1. In **Keychain Access → Certificate Assistant → Create a Certificate…**, set:
   - Name: `Hello Self-Signed` (the workflow uses this exact name)
   - Identity Type: Self-Signed Root
   - Certificate Type: **Code Signing**
2. Double-click the certificate → **Trust** → set **Code Signing** to **Always Trust**.

   > **Close the window to save.** The trust setting is only saved when you close the certificate window and enter your password. Until you do, macOS doesn't treat the certificate as trusted.

3. Check it:
   ```sh
   security find-identity -v -p codesigning
   ```
   You should see `1 valid identities found` with "Hello Self-Signed". If it says `0 valid identities found`, run it again without `-v`. A certificate listed there as `CSSMERR_TP_NOT_TRUSTED` means the trust setting from step 2 wasn't saved.

To sign a local build: `CSC_NAME="Hello Self-Signed" npm run dist -- --publish never`. `CSC_NAME` tells electron-builder which keychain identity to use. By default it only looks for "Developer ID Application" certificates.

#### For CI: export the certificate as two GitHub secrets

1. **`.p12` (certificate + private key):** Keychain Access → **My Certificates** tab → right-click "Hello Self-Signed" → Export → `.p12`. Pick a password.

   > **If `.p12` is greyed out,** you're exporting the certificate on its own, from the "All Items" or "Certificates" tab. A `.p12` needs the private key too. The "My Certificates" tab includes it.

2. **`.cer` (public certificate only):** right-click the same certificate → Export → Certificate (`.cer`).
3. Base64-encode each file and add it under the repo's **Settings → Secrets and variables → Actions**:

   | Secret | Value |
   |---|---|
   | `CSC_LINK` | `base64 -i cert.p12 \| pbcopy` |
   | `CSC_KEY_PASSWORD` | the `.p12` export password |
   | `SELF_SIGNED_CERT` | `base64 -i cert.cer \| pbcopy` |

4. Delete the exported files. The `.p12` contains your private key.

Why `SELF_SIGNED_CERT` is needed: electron-builder imports `CSC_LINK` into a temporary keychain on the runner, but on a fresh runner nobody has clicked "Always Trust". The certificate isn't a valid identity, so electron-builder prints `skipped macOS application code signing ... 0 valid identities found` and builds an **unsigned** app without failing. The workflow's *Trust self-signed certificate* step fixes that by running `security add-trusted-cert` with the `.cer`. If signing worked, the build log shows `signing ... identityName=Hello Self-Signed`.

You can't notarize a self-signed app, so leave the `APPLE_*` secrets unset. The log will say `skipped macOS notarization`, which is expected.

### 2b. Apple Developer ID (for apps other people install)

Both of these require the **Apple Developer Program** ($99/year): https://developer.apple.com/programs/

- **Code signing** proves who built the app. Squirrel.Mac uses it to check that the update comes from the same developer.
- **Notarization**: Apple scans the signed app and records it as OK. Gatekeeper checks this on first launch.

1. **Create a "Developer ID Application" certificate:** Xcode → Settings → Accounts → Manage Certificates → **+** → Developer ID Application. Or upload a CSR at https://developer.apple.com/account/resources/certificates. Then check that `security find-identity -v -p codesigning` lists `Developer ID Application: Your Name (TEAMID)`. Locally, this alone is enough: `npm run dist` finds the certificate in your keychain.
2. **Export it for CI:** Keychain Access → **My Certificates** → right-click it → Export → `.p12`.
3. **Create an app-specific password for notarization:** https://account.apple.com → Sign-In and Security → App-Specific Passwords.
4. **Find your Team ID:** https://developer.apple.com/account → Membership details. It's 10 characters.
5. **Add the secrets:**

   | Secret | Value |
   |---|---|
   | `CSC_LINK` | `base64 -i cert.p12 \| pbcopy` |
   | `CSC_KEY_PASSWORD` | the `.p12` export password |
   | `APPLE_ID` | your Apple ID email |
   | `APPLE_APP_SPECIFIC_PASSWORD` | the app-specific password |
   | `APPLE_TEAM_ID` | your Team ID |

   **Delete `SELF_SIGNED_CERT` if you set it.** The workflow uses that secret to decide whether to trust a self-signed certificate and set `CSC_NAME`. CI already trusts Apple-issued certificates.

If the `APPLE_*` variables are set, electron-builder notarizes after signing, which adds a few minutes. No config is needed in package.json for this.

> Switching certificates breaks the update chain. An app signed with the self-signed certificate won't accept an update signed with your Developer ID, so install the first Developer ID build by hand.

---

## Part 3: First release ("Hello")

```sh
git push -u origin main
npm version 0.0.1 -m "Release %s"   # skip if package.json already says 0.0.1; then: git tag v0.0.1
git push origin main --follow-tags
```

Pushing the tag starts the workflow. Watch it in the repo's **Actions** tab. A few minutes is normal; macOS runners sometimes queue. When it finishes, **Releases** shows **one** release with the dmg, the zip, two blockmaps, and `latest-mac.yml`.

> **Pushing commits doesn't release.** The workflow runs only for `v*` tags.

> **Redoing a release.** Deleting a release on GitHub leaves its tag in place. Delete the tag too, or `gh release create` in the workflow fails on the next push of that tag:
> ```sh
> git tag -d v0.0.2
> git push origin :refs/tags/v0.0.2
> ```

### Install it like a user would

Download `Hello-<version>-arm64.dmg` from the release page in your browser, open it, and **drag Hello into Applications**.

> **Run it from Applications, not Downloads.** A downloaded app is quarantined. If you open a quarantined app from Downloads, macOS uses *App Translocation*: it runs the app from a hidden, read-only copy at a random path. The updater can still find and download updates, but ShipIt can't replace a read-only app, so clicking the button does nothing. Moving the app with Finder turns off translocation.

The first launch is blocked:

- **Self-signed or unsigned:** macOS shows *"Hello" Not Opened: Apple could not verify "Hello" is free of malware.* Right-click → Open no longer gets past this dialog on current macOS. Click **Done**, then go to **System Settings → Privacy & Security** → **Open Anyway**. Alternatively, remove the quarantine flag: `xattr -dr com.apple.quarantine /Applications/Hello.app`.
- **Developer ID, notarized:** the app opens normally.

The app shows "Hello" and no button: it checked GitHub and found nothing newer.

To see the updater's logs, start the app from a terminal:

```sh
/Applications/Hello.app/Contents/MacOS/Hello
```

## Part 4: Second release ("Hello world") and the update

Change `<h1>Hello</h1>` to `<h1>Hello world</h1>` in `page/index.html`. That's the only source change. The updater code and config stay the same, so the new version can in turn find the next one. Then:

```sh
git commit -am "Say hello world"
npm version patch -m "Release %s"   # 0.0.1 → 0.0.2 in package.json + lock, commits, tags v0.0.2
git push origin main --follow-tags
```

Wait for the workflow to finish. Then quit and reopen the **installed** app:

```
Checking for update
Found version 0.0.2 (url: Hello-0.0.2-arm64-mac.zip)
Downloading update from Hello-0.0.2-arm64-mac.zip
New version 0.0.2 has been downloaded
```

After the download (about 110 MB), the **"Update available — restart to install"** button appears. Click it. The app quits, ShipIt swaps the bundle, and the app relaunches showing "Hello world". The update itself doesn't trigger Gatekeeper again, because electron-updater downloads it without the browser's quarantine flag.

If the click does nothing, check:

```sh
cat ~/Library/Caches/com.fauxneticien.electron-hello-world.ShipIt/ShipIt_stderr.log
```

- **No log file at all:** ShipIt never ran. Usually the app was run from Downloads (see App Translocation above).
- **"Code signature … did not pass validation":** the two versions weren't signed with the same certificate, or one of them was unsigned.
- **Success** ends with `Successfully launched application at file:///Applications/Hello.app/`.

The downloaded update waits in `~/Library/Caches/electron-hello-world-updater/pending/`.

---

## Part 5: The GitHub Actions workflow, line by line

```yaml
on:
  push:
    tags: ['v*']              # runs only when a tag like v0.0.2 is pushed, not on every commit
permissions:
  contents: write             # lets the built-in GITHUB_TOKEN create releases and upload files
jobs:
  release:
    runs-on: macos-latest     # a Mac build needs a Mac (Apple Silicon runner, so the build is arm64)
    steps:
      - uses: actions/checkout@v5          # clone the repo at the tag
      - uses: actions/setup-node@v5        # install Node
      - run: npm ci                        # install exact versions from package-lock.json

      # Create the release before electron-builder runs (see the note below).
      - run: gh release create "$GITHUB_REF_NAME" --title "${GITHUB_REF_NAME#v}" --notes ""

      # Only when SELF_SIGNED_CERT is set: make the runner trust the certificate,
      # like clicking "Always Trust" in Keychain Access.
      - name: Trust self-signed certificate

      - name: Build and publish
        run: |
          if [ -z "$CSC_LINK" ]; then unset CSC_LINK; fi                          # no secret → unsigned build, not an error
          if [ -n "$SELF_SIGNED_CERT" ]; then export CSC_NAME="Hello Self-Signed"; fi
          npx electron-builder --mac --publish always                            # build, sign, (notarize), upload
        env:
          GH_TOKEN: ...       # electron-builder uploads with this; GitHub creates it per run, no setup needed
          CSC_* / APPLE_*     # your secrets from Part 2 (empty if you haven't added them)
```

- **Why create the release first?** electron-builder uploads the dmg and the zip in parallel. If no release exists yet, each upload sees that, and each creates its own. You end up with **two releases with the same tag**, with the files split between them. The page shows one release, which may be missing the zip or `latest-mac.yml`, and the job still reports success. With the release already in place, both uploads go into it.
- **Why unset an empty `CSC_LINK`?** A missing secret arrives as an empty string, and electron-builder treats an empty `CSC_LINK` as "a certificate was given".
- **Why does the step say "Run if [ -z …"?** A step with no `name:` is labelled with the first line of its script. The `if` runs inside the step, so the step itself isn't conditional.
- **`GH_TOKEN` is only for uploading.** Anyone can download from a public repo's releases, so the installed app needs no token.

`releaseType: "release"` in package.json makes the release public right away. electron-builder's default is a **draft**, which the updater ignores. A draft is safer for real apps, because you can check the release before users get it, but then you have to click "Publish" yourself.

## What's left out on purpose

- **Caching** Electron and electron-builder downloads in CI (`actions/cache` on `~/Library/Caches/electron` and `~/Library/Caches/electron-builder`, plus `cache: npm` on setup-node). It saves perhaps 10–30 s per run.
- **A tag/version guard** in the workflow: `test "${GITHUB_REF_NAME#v}" = "$(node -p "require('./package.json').version")"` would fail the run instead of overwriting another release.
- **Moving to Applications automatically:** check `app.isInApplicationsFolder()` and call `app.moveToApplicationsFolder()`.
- **Windows/Linux:** add `"win": {"target": "nsis"}`, add a matrix with `windows-latest`, and use `--win`. Windows uses a separate signing certificate (or Azure Trusted Signing). Without one, updates still install but SmartScreen shows warnings.
- **Intel Macs:** `"mac": {"target": [{"target": "zip", "arch": ["universal"]}, …]}`.
- **Progress and errors:** listen to `download-progress` and `error` to show them on the page.
