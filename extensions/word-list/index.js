// Asks for a recording of each word, and says how long they are.
const WORDS = ['ŋá', 'tʰa', 'ɓa']

export async function run (items, app) {
  const lengths = []
  for (const word of WORDS) {
    const id = await app.recordAudio({ prompt: word })
    if (!id) break // cancelled
    const { duration } = await app.readAudio(id)
    lengths.push(`${word} ${duration.toFixed(1)} s`)
  }
  return lengths.length ? `Recorded ${lengths.join(', ')}` : 'Nothing recorded'
}
