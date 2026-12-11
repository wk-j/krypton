// Recorded review rounds: neutral depth, shown in detail density only.

export class FooterReviews {
  readonly el: HTMLElement;
  /** spec 146: recorded #review rounds per publishing harness instance, summed
   * for the neutral depth indicator (distinct from the attention gauge). */
  private reviewsBySource = new Map<string, number>();

  constructor() {
    // spec 146: neutral review-count depth indicator (review quality matrix),
    // published by the ACP harness via `review:quality`. Distinct from the
    // attention gauge: it means "N rounds recorded — press to inspect", never
    // "act on me", and is never coloured by badness (ADR-0004).
    this.el = document.createElement('span');
    this.el.className =
      'krypton-workspace-footer__segment krypton-workspace-footer__segment--reviews';
    this.el.hidden = true;
  }

  set(sourceId: string, totalReviews: number): void {
    if (totalReviews > 0) this.reviewsBySource.set(sourceId, totalReviews);
    else this.reviewsBySource.delete(sourceId);
  }

  /** spec 146: render the neutral review-count depth indicator — total recorded
   * #review rounds summed across sources. Deliberately NOT a gauge: a single
   * glyph + count, never coloured by badness, never pulses (ADR-0004). Hidden at
   * zero and in compact density. Distinct from the attention gauge — depth
   * ("inspect"), not demand. */
  render(detail: boolean): void {
    let n = 0;
    for (const total of this.reviewsBySource.values()) n += total;
    if (n <= 0 || !detail) {
      this.el.hidden = true;
      this.el.replaceChildren();
      this.el.removeAttribute('title');
      return;
    }
    this.el.hidden = false;
    const glyph = document.createElement('span');
    glyph.className = 'krypton-workspace-footer__reviews-glyph';
    glyph.textContent = '◷';
    const label = document.createElement('span');
    label.textContent = `${n} review${n === 1 ? '' : 's'}`;
    this.el.replaceChildren(glyph, label);
    this.el.title = `${n} recorded review round${n === 1 ? '' : 's'} — press ⌘P ' to inspect the review quality matrix`;
  }
}
