// Pinned Apache-2.0 English voices for Phonon 31M (gradium/phonon-voices).
import { KOKORO_VOICES } from "./kokoro-voices.js";

export const PHONON_VOICES_REV = "48cc4f312168a83651a71485b58640f09ad4bc36";

const b64hex = s => [...atob(s + "=")].map(c => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
const PACKED = "Harper|US|Modern|4SZHfMpw-p46Ywgs|az2m4teWogxRr4ksSCvWUJ+4gmeiIa/4PIcIQ97ioSM\nJuniper|US|Cheerful|NIWIOv5vTi5eRMj8|REN46wa3xJK4bo/H0T5NsaPAzz5oiRqWC/bwpBoT7zU\nRussell|US|Energetic|_6Aslh2DxfmnRLmP|vq6eQDDvzgqTX8sPgH3AeE1Zi8qoetSqywR0NrHqpBE\nMiles|US|Decisive|d9XCyhjo4JhkHF1d|6rIOTxWbSM+8AbGIWATiT2gfgOemT5CRgnY6TjNhvug\nBrooklyn|US|Warm|D6COLz20Hw7uh3UK|t794L8G8i09iAL7O400rQPl6Eb3OoNA4XgiAo9cP2o8\nDelia|US|Grounded|nGzMHMPAWGaJFHOo|oMPcuRsiR+ylZTa+mujovswcgHsRNsX+EBVS1qFVsko\nEaston|US|Punchy|LMDIYE0Oa377Qh6Z|RcWCZzyyDtsE3cyitaiGXd+wqCWZ762yaQIeh9IPvdQ\nEverly|US|Soft|vjFyp2BcCyTlUmYb|lY6pTaFPRt1Ix/ZK2sEe0q0qpF98zRZd/rq1JyZkQC4\nHadley|US|Settled|bXwrkHhURL1VFJdG|qHmTiqmi3wqCIL2t74gTeSn3Hoh72R59sgW9X6EWYdI\nMarlowe|US|Bubbly|Bla6SbVMczYnOhfK|9znoxMdu5/kufJSoIAJ0jIzSLplYKsSfe5uUzWN4bhg\nMicah|US|Buoyant|40QrMVgAxFiUnP9f|DeEJjRBRaGoTjQaOg/8J3rUFMyi8dOyVQaH9uQv8JNo\nPreston|US|Focused|qIxlZ7Ei8KvWlyQH|bgS4TTrodRsivKCk9jk2+ctkj08hgrLQeIBx6hwLaKE\nSterling|US|Theatrical|6MFfc37kq0sBjBjy|BEfBBlBQl4E/0BAVGJc5NOKINBsYetv7LQv5tMmgwC4\nTrevor|US|Resonant|0zLApsZfVLLNaEGl|3BNByJN69VNOa7zFwPxefBAxIim1kGEigHT5NoP+ImE\nZoey|US|Playful|NbpkqMVS3CJeq2j8|l8f4wlNBNXRAargN0j9Jw+uyUXFjsAqb+GucTPQ+fiM\nTilly|UK|Welcoming|4rdlkbxRv4m3UQTW|GCU2iZav/UbRFdx3qOOwsH28N16GEJ+OPbRIl9hCwHk\nReuben|UK|Confident|CF0NgaMwHMMrHZn0|3FN0eOqtwaUlf82i41AauB4UwRGl2VpYOPNQ2yr9Dxo\nAlfie|UK|Forward|X6NceqF285Gr04gb|TedUl//zAwFo6KptyiP/6zMrG8jCXQvzUHzq2slTrpw\nBryony|UK|Rich|gfP44RlHwr2kEwk7|vMIHpzt4heRbSatjPTN3oQFYKS46fO+c1nZK0Qfxy5s\nEdwin|UK|Firm|zUCxzrOrugTSis03|/x0HNbi0VxBGKx0fhG2gQPlwxutix8Lzbb+45b3nTx4\nElodie-Rose|UK|Crisp|y9bQqIDnyxwqK01t|IerenYOy5muTZOG2zZmaOmcEwACnHyfzTgWs5c39WLs\nFreya|UK|Glossy|GgfEkEJtxZR7gnpy|6zzUdBg0nmGECMFr6nFTmIs60EtBpgMwOd1HSppNzSM\nHugh|UK|Airy|YyKcxPG7iIgS3jsK|MWnXS0elTR6xXkwkP1Y5Or6f6Qx+HDCOz5buZ2GLFSo\nImogen|UK|Friendly|gDT1nz7Ie36ZhL-C|GYCrPDX6mKJbXzteZD/YUuFMqKEqSiawaq8avyqMaLE\nLottie|UK|Bright|m9MxpY6IUGXtWp76|qQbr8X5D/e0Ss9a9B3q7LfM7yG7/UcG+64Ll1BZSfbM\nMaeve|UK|Sparky|6PWnV0Nq4wu7RVBT|VklO5n1TOtIn/w39CxwT/1qpHxrW5ZbmbCmGujAF6EQ\nPippa|UK|Upbeat|uem82D50GRv2Dwma|1BqPAdbjNFDxzgYtMykU2hC+7pnlhdq1MXUHBvGHxIo\nSpencer|UK|Light|JOW0vchyswkQUMDS|zJrBEHsP/OKCN0oZvre/qVhHck5revusmRtK5Cd9Xm0\nTeddy|UK|Direct|Zn7g6NxLqXlJb7Qi|uuoOqVBvMjel6/xhr7fHLb0YnFYDsZnvQvuwDb2jeeA\nToby|UK|Attentive|dME3IWyZBvmh1n1q|CasxXH9LcrTXHmbLdWGEzt+x8U0iLQluEVv5W/57Kdw\nAzgorath|Char|Demon|dGyGDKo2osj7h3s7|g5AOAgwUlGQmYUxlU8WhOLpid+GqppgyIjvQ8Pi3OJM\nCaptain Silas Blackwater|Char|Pirate|xPDpsV3F592srkjA|oJ9hWwCEmA68QHbXFVC/c8zY1N8Ha7vuSpvrUjoTedk\nFairy Godmother|Char|Fairy|QXNr0SvkukLB4wPq|85DAn14nnA8hcZlaU0uS9cpcg0Q5Boedpo/CdEX4nYk\nFennick the Young Elf|Char|Elf|cXoIXJ2llS8S0WOW|oFlE5MadYdENZvaJF1ugsIGTDfLXeyLwTQCsQNPWnss\nGrub the Ogre|Char|Ogre|cYtsRSxV5q9IMehn|sw+oR2huwetr6MW+pLalxQdupmw/8FPPmCEKFV2KrR4\nMaster Aldric|Char|Wizard|gSgG5Tor0GPEnqzC|qDQwzAIrhcg3U/hZ+eRPQGZRZG2rmU/O2O96mogAWXE\nMorwenna of the Deep|Char|Husky|nOykTmcH9ydsGGIc|L/LbkecGSGI9+NQsDc18M2svFMtDYtYCog8pKk2GIVQ\nOld Mortlake|Char|Gravedigger|lX3LavMNdlIbgEHH|0/lCkgXlkG3NPHjtr3ydUUjH44njTILIb3LxVK212SM\nSir Bramwell|Char|Knight|y2eiKxtQo2B67deU|s86meJrrWIIq8WugjE5RBdf+u4QNy2e0f0JsGdGo8gk\nThe Snow Queen|Char|Regal|NIWoEurJHMJjyUTe|vIqPy5W7TzLS1Ddqpp2BsYazui+Om2y2pAOysZRZDoU\nThe Thing Under the Stairs|Char|Gravelly|GXaSqMEmOg12OIYb|v6N7rJiu+7negPeSxH0BoPnjuU5zd2FpBAwknItyJ1k\nVyrmathrax the Ancient|Char|Dragon|xO8xQo3BrB8FuI6J|Y6tLFUJ4RKgESAoWA3dCYuiQPe4zyyeeJ0mGDb+u3RA";

export const PHONON_VOICES = PACKED.split("\n").map((row, i) => {
  const [name, reg, tone, voiceId, b64] = row.split("|");
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return {
    ...KOKORO_VOICES[i % 8],
    id: "phonon_" + slug.replace(/-/g, "_"),
    name, reg, group: reg.toLowerCase(), tone, sample: slug, voiceId,
    sha256: b64hex(b64),
    file: "voices/" + voiceId + ".safetensors",
    seed: 101 + i * 7,
    engine: "phonon",
    gain: undefined, // Not measured: these stay at the model's own level.
  };
});
