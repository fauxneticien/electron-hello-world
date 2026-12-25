// Which project is open, and opening another. The app loads the page again
// when that changes.
function recentItem ({ file, name, folder, missing }) {
  const li = document.createElement('li')
  const open = makeButton(name, () => attempt(() => unwrap(window.project.openRecent(file))))
  open.disabled = missing
  li.append(open, ` ${folder}${missing ? ' (not found)' : ''} `)
  li.append(makeButton('Remove from list', () => attempt(async () => {
    await unwrap(window.project.forget(file))
    await showProject()
  })))
  return li
}

async function showProject () {
  const { open, problem, recent } = await unwrap(window.project.state())
  document.title = open?.name ?? 'Hello'
  document.getElementById('project').textContent = open?.name ?? 'Projects'
  document.getElementById('folder').textContent = open?.folder ?? 'Open a project, or make a new one.'
  document.getElementById('contents').hidden = !open
  document.getElementById('recent').hidden = !recent.length
  document.querySelector('#recent ul').replaceChildren(...recent.map(recentItem))
  if (problem) error.textContent = problem
}

document.getElementById('new-project').onclick = () => attempt(() => unwrap(window.project.create()))
document.getElementById('open-project').onclick = () => attempt(() => unwrap(window.project.choose()))
attempt(showProject)
