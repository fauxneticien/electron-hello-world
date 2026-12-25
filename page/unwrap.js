// Turns a reply from the main process (see ipc.js) into its value,
// or throws its error. Done here, not in the preload, because errors
// lose their code on the way from the preload to the page.
async function unwrap (reply) {
  const { value, error } = await reply
  if (error) throw Object.assign(new Error(error.message), { code: error.code })
  return value
}
