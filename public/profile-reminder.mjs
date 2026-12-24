export function profileContextIsEmpty({ resume = '', job = '', playbook = '' } = {}) {
  return [resume, job, playbook].every(value => !String(value).trim());
}
