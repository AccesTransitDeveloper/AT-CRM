/** One persistent media element: closing the SOS UI must not silence active calls. */
export class SosRingtone {
  readonly audio: HTMLAudioElement;
  private previewTimer: ReturnType<typeof setTimeout> | undefined;
  private version = 0;
  private destroyed = false;

  constructor(src: string, private onFailure: () => void,
    createAudio: (src: string) => HTMLAudioElement = src => new Audio(src)) {
    this.audio = createAudio(src);
    this.audio.preload = "auto";
    this.audio.volume = 1;
    this.audio.addEventListener("error", this.handleError);
  }

  private handleError = () => {
    this.stop();
    this.onFailure();
  };

  async play(loop: boolean): Promise<boolean> {
    this.clearPreview();
    this.audio.loop = loop;
    const version = ++this.version;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      // Start synchronously inside the user's click to unlock browser playback.
      await Promise.race([
        this.audio.paused ? this.audio.play() : Promise.resolve(),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error("SOS audio playback timed out")), 4000);
        })
      ]);
      if (this.destroyed || version !== this.version) return false;
      if (!loop) this.previewTimer = setTimeout(() => this.stop(), 3000);
      return true;
    } catch {
      if (!this.destroyed && version === this.version) this.handleError();
      return false;
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  private clearPreview() {
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this.previewTimer = undefined;
  }

  stop() {
    this.version++;
    this.clearPreview();
    this.audio.pause();
    this.audio.currentTime = 0;
    this.audio.loop = false;
  }

  destroy() {
    this.destroyed = true;
    this.stop();
    this.audio.removeEventListener("error", this.handleError);
    this.audio.removeAttribute("src");
    this.audio.load();
  }
}
