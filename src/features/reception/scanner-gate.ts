/**
 * ZXing cannot distinguish an unreadable label from an absent one.
 * Keep the previous label latched across missed frames and pauses.
 */
export class ScannerGate {
  private label = '';
  private paused = false;

  accept(label: string, busy: boolean) {
    if (!label || busy || this.paused || label === this.label) return false;
    this.label = label;
    return true;
  }

  hold(label: string) { this.label = label; }
  pause() { this.paused = true; }
  resume() { this.paused = false; }
  nextLabel() { this.label = ''; this.resume(); }
}
