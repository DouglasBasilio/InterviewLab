import { formatInterviewResume } from './settings-resume.mjs';

self.addEventListener('message', ({ data }) => {
  try {
    self.postMessage({ text: formatInterviewResume(data.profile, data.job) });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
});
