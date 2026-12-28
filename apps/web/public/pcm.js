// The output stays silent. Only mono input samples go to the page.
class PcmCapture extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (channel) this.port.postMessage(channel);
    return true;
  }
}
registerProcessor("pcm", PcmCapture);
