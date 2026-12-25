// Recordings that a crash or quitting left behind: keep or delete them.
const unfinished = document.getElementById('unfinished')

function unfinishedItem ({ id, saved: time }) {
  const li = document.createElement('li')
  const audio = document.createElement('audio')
  audio.controls = true
  audio.src = `/media/${id}`
  const act = (action) => () => attempt(async () => {
    await unwrap(action(id))
    await showItems()
    await showUnfinished()
  })
  li.append(new Date(time).toLocaleString(), audio,
    makeButton('Keep', act(window.recordings.keep)), ' ', makeButton('Delete', act(window.recordings.remove)))
  return li
}

async function showUnfinished () {
  const found = await unwrap(window.recordings.unfinished())
  unfinished.hidden = !found.length
  unfinished.querySelector('ul').replaceChildren(...found.map(unfinishedItem))
}

attempt(showUnfinished)
