const list = document.getElementById('items')
const form = document.getElementById('add')
const error = document.getElementById('error')

function show (item) {
  const li = document.createElement('li')
  li.textContent = item.name
  li.title = `${item.id}, added ${new Date(item.created).toLocaleString()}`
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

attempt(async () => (await unwrap(window.items.list())).forEach(show))
