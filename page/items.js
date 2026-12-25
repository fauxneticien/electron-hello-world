const list = document.getElementById('items')
const form = document.getElementById('add')
const error = document.getElementById('error')

function player ({ id, kind, status }) {
  const div = document.createElement('div')
  if (status === 'missing') {
    div.textContent = 'File not found. It may have been moved, renamed or deleted.'
    return div
  }

  const media = document.createElement(kind)
  media.controls = true
  media.preload = 'metadata'
  media.src = `/media/${id}`
  media.onerror = () => div.replaceChildren("This file can't be played.")
  div.append(media)
  if (status === 'changed') div.append(' This file has changed since it was added.')
  return div
}

function show (item) {
  const li = document.createElement('li')
  li.textContent = item.name
  li.title = `${item.id}, added ${new Date(item.created).toLocaleString()}`
  item.media.forEach((file) => li.append(player(file)))
  list.append(li)
}

async function attempt (action) {
  error.textContent = ''
  try {
    await action()
  } catch (err) {
    error.textContent = err.message
  }
}

form.onsubmit = (event) => {
  event.preventDefault()
  attempt(async () => {
    show(await unwrap(window.items.add(form.elements.name.value)))
    form.reset()
  })
}

async function showItems () {
  const items = await unwrap(window.items.list())
  list.replaceChildren()
  items.forEach(show)
}
attempt(showItems)

// Shows what was added, and says what wasn't.
const link = (reply) => attempt(async () => {
  const { added, skipped } = await unwrap(reply)
  added.forEach(show)
  error.textContent = skipped.map(({ name, reason }) => `${name}: ${reason}`).join(' · ')
})

document.getElementById('choose').onclick = () => link(window.media.choose())

window.ondragover = (event) => {
  // Without this the page doesn't get the drop.
  if (event.dataTransfer.types.includes('Files')) event.preventDefault()
}
window.ondrop = (event) => {
  if (!event.dataTransfer.files.length) return
  event.preventDefault()
  link(window.media.drop([...event.dataTransfer.files]))
}
