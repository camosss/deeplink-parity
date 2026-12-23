/**
 * `$(NAME)` is an Xcode build setting, `${NAME}` is a gradle manifest placeholder (and
 * Xcode's alternate spelling). Both are filled in at build time, and neither can occur in
 * a real host — looking one up only produces a DNS error for a domain nobody declared
 */
export function hasPlaceholder(host: string) {
  return host.includes('$(') || host.includes('${')
}
