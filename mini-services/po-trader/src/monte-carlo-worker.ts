// Isolated on-demand research process. No credentials, provider calls or orders.
import { inspectSnapshot } from './monte-carlo'
let input = ''
for await (const chunk of process.stdin) {
  input += chunk.toString()
  if (input.length > 200_000) process.exit(2)
}
try {
  const result = inspectSnapshot(JSON.parse(input))
  process.stdout.write(JSON.stringify(result))
} catch { process.exit(2) }
