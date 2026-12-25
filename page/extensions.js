// A button for each extension that can export, and a note about broken ones.
const saved = document.getElementById('saved')

attempt(async () => {
  const { exporters, problems } = await unwrap(window.extensions.list())

  for (const { id, label } of exporters) {
    const button = document.createElement('button')
    button.textContent = `Export as ${label}…`
    button.onclick = () => attempt(async () => {
      saved.textContent = ''
      const file = await unwrap(window.extensions.exportItems(id))
      if (file) saved.textContent = `Saved ${file}`
    })
    document.getElementById('exporters').append(button, ' ')
  }

  document.getElementById('problems').textContent = problems
    .map(({ folder, message }) => `Extension "${folder}" was skipped: ${message}`).join(' · ')
})
