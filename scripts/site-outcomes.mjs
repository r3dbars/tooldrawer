// Only a chat panel tells its host how a run ended (src/ui/run-outcome.js).
// The website never sends it, so scripts/build-html.mjs gives its pages stand-ins.
export const siteOutcomes = {
  name: "site-run-outcomes",
  setup(build) {
    build.onLoad({ filter: /\/src\/ui\/run-outcome\.js$/ }, () => ({
      contents: 'const n=()=>{};export const runEnded=n,resultSaved=n,cancelOutcomes=n,setOutcomeSink=n,outcomeContext=n,latestOutcome=n,holdOutcomes=()=>n,OUTCOME_NOTICE="";',
      loader: "js",
    }));
  },
};
