// evaluated in the page: draws the given frames side by side at half size and uploads the picture to the test server
async function montage(name, frames) {
  const tf = timelineFilm, st = tf.app.story, L = st.L, c = document.createElement('canvas'), one = document.createElement('canvas');
  one.width = L.W; one.height = L.H; c.width = frames.length * L.W / 2; c.height = L.H / 2; const ctx = c.getContext('2d');
  await document.fonts.ready;
  frames.forEach((f, i) => { const fi = f < 0 ? st.frames.length + f : f; tf.drawFrame(one.getContext('2d', { alpha: false }), st, fi, tf.app.opts, 1); ctx.drawImage(one, i * L.W / 2, 0, L.W / 2, L.H / 2); });
  const b = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9)); await fetch('/upload/' + name, { method: 'POST', body: b });
  return name + ' ' + c.width + 'x' + c.height + ' frames=' + st.frames.length;
}
