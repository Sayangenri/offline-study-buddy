// Small one-off animations. The CSS turns them off for people who ask for less motion.

const WORD_GAP_MS = 35;

/** Returns a function that shows a growing text in `element`, fading in each new word. */
export function revealWords(element) {
  const shown = [];
  return (text) => {
    const words = text.match(/\S+/g) ?? [];
    const gaps = text.match(/\s+/g) ?? []; // line breaks matter in lists and letters
    let fresh = 0;
    words.forEach((word, i) => {
      if (shown[i]) {
        // The last word may have been only half written.
        if (shown[i].textContent !== word) shown[i].textContent = word;
        return;
      }
      const span = document.createElement('span');
      span.className = 'word';
      span.textContent = word;
      span.style.animationDelay = `${fresh * WORD_GAP_MS}ms`;
      fresh += 1;
      if (i) element.append(gaps[i - 1]);
      element.append(span);
      shown.push(span);
    });
  };
}

/** The network went away and nothing broke: fly a plane along the string. */
export function flyPlane(plane, string) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (const running of plane.getAnimations()) running.cancel();
  const distance = plane.parentElement.clientWidth + 80;
  const flight = plane.animate([
    { transform: 'translate(-60px, 0) rotate(0deg)', opacity: 1 },
    { transform: `translate(${distance * 0.45}px, -6px) rotate(-4deg)`, opacity: 1, offset: 0.5 },
    { transform: `translate(${distance}px, -70px) rotate(-16deg)`, opacity: 1 },
  ], { duration: 2400, easing: 'cubic-bezier(0.45, 0, 0.7, 1)' });
  setTimeout(() => string.pluck(0.35, 0.6), 1000);
  flight.finished.catch(() => {}); // cancelled by a second flight
}
