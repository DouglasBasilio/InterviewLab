/** O navegador oferece as fontes, mas só uma aba com áudio pode iniciar a gravação. */
export async function captureTabAudio(mediaDevices = navigator.mediaDevices) {
  if (!mediaDevices?.getDisplayMedia) {
    throw new Error('A captura de tela não está disponível neste navegador.');
  }
  const stream = await mediaDevices.getDisplayMedia({
    video: { displaySurface: 'browser', frameRate: 1, width: { ideal: 640 }, height: { ideal: 360 } },
    audio: true,
    systemAudio: 'exclude',
    windowAudio: 'exclude',
    monitorTypeSurfaces: 'exclude',
    selfBrowserSurface: 'exclude',
    surfaceSwitching: 'exclude'
  });
  try {
    if (stream.getVideoTracks()[0]?.getSettings().displaySurface !== 'browser') {
      throw new Error('Selecione a aba da chamada para compartilhar somente o áudio da guia.');
    }
    if (!stream.getAudioTracks().length) {
      throw new Error('Ative Compartilhar áudio da guia ao selecionar a aba.');
    }
    return stream;
  } catch (error) {
    for (const track of stream.getTracks()) track.stop();
    throw error;
  }
}
