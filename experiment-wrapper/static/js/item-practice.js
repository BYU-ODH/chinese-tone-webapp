/*
 * Single-item practice in a pop-up (Figma Frame 145 / 147).
 *
 * Any element with data-practice-item="<item id>" opens it. The server opens
 * an extra-practice session for that item (POST /items/<id>/practice/) and
 * hands back the component's phrase; each `attempt` event is saved to that
 * session exactly as in a lesson, so it counts toward the item's pass
 * percentage but never toward a lesson score. No attempt limit, no timers.
 *
 * The <tone-phrase-trainer> is created once and reused: it holds the speaker
 * normalizer, so calibrating once covers every pop-up on the page. It is
 * detached while the pop-up is closed — the component listens for the space
 * bar on the whole window and holds the microphone while connected.
 */

const dialog = document.getElementById('practice-dialog');
if (dialog) {
  const body = dialog.querySelector('[data-el="body"]');
  const verdict = dialog.querySelector('[data-el="verdict"]');
  const diagnostic = dialog.querySelector('[data-el="diagnostic"]');
  let trainer = null;
  let current = null; // { itemId, attemptUrl }

  const csrfToken = () => {
    const m = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]*)/);
    return m ? decodeURIComponent(m[1]) : '';
  };

  function clearFeedback () {
    verdict.hidden = true;
    verdict.textContent = '';
    diagnostic.textContent = '';
  }

  async function ensureTrainer () {
    if (trainer) return trainer;
    await import(document.querySelector('meta[name="tone-trainer-src"]').content);
    trainer = document.createElement('tone-phrase-trainer');
    trainer.setAttribute('hide-nav', '');
    trainer.setAttribute('hide-attestation', '');
    trainer.addEventListener('attempt', onAttempt);
    return trainer;
  }

  async function open (itemId) {
    clearFeedback();
    dialog.showModal();
    let data;
    try {
      const response = await fetch(`/items/${itemId}/practice/`, {
        method: 'POST',
        headers: { 'X-CSRFToken': csrfToken() }
      });
      if (!response.ok) throw new Error(`server said ${response.status}`);
      data = await response.json();
    } catch (err) {
      console.error('could not open practice', err);
      diagnostic.textContent = "Couldn't open practice — check your connection.";
      return;
    }
    current = { itemId: data.itemId, attemptUrl: data.attemptUrl };
    const t = await ensureTrainer();
    if (!t.isConnected) body.append(t);
    t.phrases = [data.phrase];
    t.reset();
  }

  async function onAttempt (event) {
    if (!current) return;
    try {
      const response = await fetch(current.attemptUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrfToken() },
        body: JSON.stringify({ itemId: current.itemId, detail: event.detail })
      });
      if (!response.ok) throw new Error(`server said ${response.status}`);
      const result = await response.json();
      verdict.hidden = false;
      verdict.textContent = result.passed ? 'Great Job!' : result.label;
      verdict.style.background = result.color;
      verdict.classList.toggle('verdict--close', result.verdict === 'close');
      diagnostic.textContent = result.passed ? '' : (result.diagnostic || '');
    } catch (err) {
      console.error('could not save attempt', err);
      diagnostic.textContent = "Couldn't save that attempt — check your connection.";
    }
  }

  document.addEventListener('click', (event) => {
    const opener = event.target.closest('[data-practice-item]');
    if (!opener) return;
    event.preventDefault();
    open(opener.dataset.practiceItem);
  });

  // A click on the backdrop closes the pop-up, like the × does.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => {
    current = null;
    if (trainer) trainer.remove();
  });
}
