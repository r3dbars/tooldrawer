// Extra onnxruntime settings for the speech models (Kokoro and Moonshine).
// Since 1.31, onnxruntime picks Arm's KleidiAI kernels on some processors, such as
// recent Apple silicon. They round differently, enough to change the words that are
// spoken or heard. The standard kernels give the same words as the website.
// Processors without KleidiAI ignore this.
export const SPEECH_CPU = Object.freeze({ mlas: Object.freeze({ disable_kleidiai: "1" }) });
