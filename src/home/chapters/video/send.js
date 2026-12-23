// "Send myself the link", for people who read this on a phone, where the three video tools can't run.
// Opens the phone's own share sheet with the tool's name and address. Without one it copies the address: parts/copy.js does that for any button with data-copy.
export default c => {
  for (const b of c.$$('.send')) {
    if (!navigator.share) { b.dataset.copy = b.dataset.send; continue; }
    b.addEventListener('click', () => navigator.share({ title: b.dataset.name, url: b.dataset.send }).catch(() => {})); // closing the sheet is not an error
  }
};
