import { tailorCv } from '../shared/cv-tailor.mjs';

export function formatInterviewResume(profile, job) {
  const cv = tailorCv(profile, { job, targetTitle: profile.identity.defaultTitle });
  const skills = cv.skillGroups.map(group => group.label + ': ' + group.skills.join(', '));
  const experiences = cv.experiences.map(experience => [
    experience.role + ' | ' + experience.company + ' | ' + experience.dates,
    ...experience.bullets.map(bullet => '- ' + bullet.text)
  ].join('\n'));
  const education = cv.education.map(item => [item.course, item.institution, item.dates, item.note].filter(Boolean).join(' | '));
  return [
    cv.identity.name,
    cv.identity.title,
    cv.professionalSummary,
    ['CORE SKILLS', ...skills].join('\n'),
    ['PROFESSIONAL EXPERIENCE', ...experiences].join('\n\n'),
    ['EDUCATION', ...education].join('\n')
  ].join('\n\n');
}

export function createResumeWorker() {
  let worker = null;
  let rejectPending = null;

  function cancel() {
    worker?.terminate();
    worker = null;
    const reject = rejectPending;
    rejectPending = null;
    reject?.(new Error('Geração substituída.'));
  }

  return {
    cancel,
    generate(profile, job) {
      cancel();
      return new Promise((resolve, reject) => {
        const current = new Worker(new URL('./settings-resume-worker.mjs', import.meta.url), { type: 'module' });
        worker = current;
        rejectPending = reject;
        function finish(error, text) {
          if (worker !== current) return;
          current.terminate();
          worker = null;
          rejectPending = null;
          if (error) reject(error);
          else resolve(text);
        }
        current.addEventListener('message', ({ data }) => {
          finish(data.error ? new Error(data.error) : null, data.text);
        });
        current.addEventListener('error', event => finish(new Error(event.message)));
        current.postMessage({ profile, job });
      });
    }
  };
}

export function bindResumeToJob({
  job, resume, status, restore, readProfile,
  buildResume = formatInterviewResume, cancelBuild = () => {}, onBusy = () => {}
}) {
  let timer = null;
  let pending, profileRequest;
  let revision = 0;
  let original = null;

  function invalidate() {
    clearTimeout(timer);
    timer = null;
    pending = null;
    revision++;
    cancelBuild();
    onBusy(false);
  }

  function reset() {
    invalidate();
    original = null;
    restore.hidden = true;
    status.textContent = '';
  }

  function update() {
    const description = job.value.trim();
    const before = resume.value;
    const current = revision;
    if (!description) return;
    onBusy(true);
    status.textContent = 'Preparando o currículo para a vaga...';
    profileRequest ??= readProfile().catch(error => {
      profileRequest = null;
      throw error;
    });
    pending = profileRequest.then(async profile => {
      if (revision !== current || job.value.trim() !== description || resume.value !== before) return;
      const tailored = await buildResume(profile, description);
      if (revision !== current || job.value.trim() !== description || resume.value !== before) return;
      original ??= before;
      resume.value = tailored.slice(0, resume.maxLength);
      restore.hidden = false;
      status.textContent = 'Currículo atualizado para esta vaga. Revise o texto antes de aplicar.';
    }).catch(() => {
      if (revision === current) status.textContent = 'Não foi possível preparar o currículo. Você pode preencher o campo manualmente.';
    }).finally(() => {
      if (revision === current) {
        pending = null;
        onBusy(false);
      }
    });
    return pending;
  }

  function restoreOriginal() {
    if (original !== null) resume.value = original;
    reset();
  }

  job.addEventListener('input', () => {
    restoreOriginal();
    if (job.value.trim()) {
      status.textContent = 'Preparando o currículo para a vaga...';
      onBusy(true);
      timer = setTimeout(() => {
        timer = null;
        void update();
      }, 350);
    }
  });
  resume.addEventListener('input', reset);
  restore.addEventListener('click', restoreOriginal);
  return {
    reset,
    hasPending() {
      return Boolean(timer !== null || pending);
    },
    flush() {
      if (timer === null) return pending;
      clearTimeout(timer);
      timer = null;
      return update();
    }
  };
}
