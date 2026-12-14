// senpi utils `shell-quote.ts`(oh-my-openagent ceec5ecc4b)를 이식했다. 코드는 원문과 같다.
/**
 * Quote one argument for a POSIX shell so it pastes back as exactly that argument: wrap it in
 * single quotes and turn every embedded single quote into '\'' (close, escaped quote, reopen).
 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}
