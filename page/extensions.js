// Buttons to export with each extension, and to install and remove them.
const saved = document.getElementById('saved')
const installForm = document.getElementById('install')
const extensionStatus = document.getElementById('extension-status')

function makeButton (text, action) {
  const element = document.createElement('button')
  element.textContent = text
  element.onclick = action
  return element
}

// A button that runs an extension, with one to stop it next to it meanwhile.
function runner (id, text, action) {
  const start = makeButton(text, () => attempt(async () => {
    saved.textContent = ''
    const stop = makeButton('Stop', () => window.extensions.stop(id))
    start.disabled = true
    start.after(' ', stop)
    try {
      saved.textContent = await action()
    } finally {
      start.disabled = false
      stop.remove()
    }
  }))
  return start
}

const exporter = ({ id, label }) => runner(id, `Export as ${label}…`, async () => {
  const file = await unwrap(window.extensions.exportItems(id))
  return file ? `Saved ${file}` : ''
})

const actor = ({ id, label }) => runner(id, label, async () => {
  try {
    return await unwrap(window.extensions.run(id))
  } finally { // it may have added recordings, also if it failed
    await showItems()
    await showUnfinished()
  }
})

function installedItem ({ id, label, version, repo }) {
  const li = document.createElement('li')
  li.append(`${label} ${version ?? ''} (${repo ? `github.com/${repo}` : 'added by hand'}) `)
  li.append(makeButton('Remove', () => change(async () => {
    await unwrap(window.extensions.remove(id))
    return `Removed ${label}`
  })))
  return li
}

async function showExtensions () {
  const { actions, exporters, installed, problems } = await unwrap(window.extensions.list())
  document.getElementById('exporters').replaceChildren(...exporters.flatMap((one) => [exporter(one), ' ']))
  document.getElementById('actions').replaceChildren(...actions.flatMap((one) => [actor(one), ' ']))
  document.getElementById('installed').replaceChildren(...installed.map(installedItem))
  document.getElementById('problems').textContent = problems
    .map(({ folder, message }) => `Extension "${folder}" was skipped: ${message}`).join(' · ')
}

// Installs or removes, one at a time, and says how it went.
async function change (action) {
  const buttons = document.querySelectorAll('#install button, #installed button')
  buttons.forEach((element) => { element.disabled = true })
  extensionStatus.textContent = 'Working…'
  try {
    extensionStatus.textContent = await action()
    await showExtensions()
  } catch (err) {
    extensionStatus.textContent = err.message
  } finally {
    buttons.forEach((element) => { element.disabled = false })
  }
}

installForm.onsubmit = (event) => {
  event.preventDefault()
  change(async () => {
    const label = await unwrap(window.extensions.install(installForm.elements.url.value))
    if (!label) return ''
    installForm.reset()
    return `Installed ${label}`
  })
}

attempt(showExtensions)
