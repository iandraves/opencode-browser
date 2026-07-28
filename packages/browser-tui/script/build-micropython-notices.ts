const output = new URL("../public/THIRD_PARTY_NOTICES.txt", import.meta.url)
const addendum = (await Bun.file(new URL("./micropython/THIRD_PARTY_NOTICES.txt", import.meta.url)).text()).trim()
const current = await Bun.file(output).text()
const marker = "MicroPython Browser Runtime\n==========================="
const index = current.indexOf(marker)
const base = (index === -1 ? current : current.slice(0, index)).trimEnd()

await Bun.write(output, `${base}\n\n${addendum}\n`)
console.log(`Updated ${output.pathname} with MicroPython runtime notices`)
