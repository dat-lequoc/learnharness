export const spec = JSON.parse(document.querySelector('#spec').textContent);
export const root = document.querySelector('main');
export const get = (selector) => root.querySelector(selector);
export function element(tag, text, classes = '') {
  const node = document.createElement(tag);
  node.className = classes;
  node.textContent = text;
  return node;
}
export function button(label, handler, classes = '') {
  const node = element('button', label, classes);
  node.type = 'button';
  node.addEventListener('click', handler);
  return node;
}
export function header(subject, title, reset) {
  document.title = title;
  const heading = element('header', '');
  const titleGroup = element('div', '');
  titleGroup.append(element('span', subject, 'eyebrow'), element('h1', title));
  heading.append(titleGroup, button('↺  Reset', reset, 'quiet'));
  root.append(heading);
}
export function predict(question, answers, correct, explain) {
  const section = element('section', '', 'predict');
  const copy = element('div', '');
  const response = element('p', question);
  response.setAttribute('aria-live', 'polite');
  const tag = element('span', 'Predict', 'eyebrow');
  copy.append(tag, response);
  const choices = element('div', '', 'choices');
  for (const [index, label] of answers.entries()) {
    const choice = button(label, () => {
      const right = index === correct;
      for (const child of choices.children) delete child.dataset.answer;
      tag.textContent = right ? 'Correct' : 'Try again';
      tag.style.color = right ? 'var(--mint)' : 'var(--gold)';
      response.textContent = right ? explain : question;
      choice.dataset.answer = right ? 'right' : 'wrong';
    });
    choices.append(choice);
  }
  section.append(copy, choices);
  get('.predict')?.remove();
  root.append(section);
}
export function ready(snapshot) {
  window.lesson = { snapshot };
  document.body.dataset.ready = 'true';
}
