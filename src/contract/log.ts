/** Log line emitted by the log bus and streamed to the WebUI. */
export interface LogLine {
  seq: number;
  time: string;
  source: string;
  text: string;
}
