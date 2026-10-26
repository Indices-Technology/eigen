import { createApp } from './app.ts'

const port = Number(process.env.PORT) || 4200
createApp().listen(port, () => {
  console.log(`Eigen listening on :${port}`)
})
