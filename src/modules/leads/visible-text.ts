/** What a visitor actually reads: no scripts, styles, comments or tags. */
export function visibleText(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script\b[^>]*>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style\b[^>]*>/gi, ' ')
    .replace(/<noscript\b[\s\S]*?<\/noscript\b[^>]*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    // a comment left open hides the rest of the page from a visitor; it is also what a page cut at its size limit ends with
    // (gallowaylane.com: the cut fell inside «<!-- For Pages -->» and the open half was taken for visible code)
    .replace(/<!--[\s\S]*$/, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/<[a-z/][^>]*$/i, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}
