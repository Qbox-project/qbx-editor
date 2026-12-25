/** Preserve the visible byte range when sending pooled Node buffers to the webview. */
export function waveMessage(wave: Buffer, revision: number, request: unknown) {
    const wav = wave.byteLength === wave.buffer.byteLength ? wave.buffer : wave.buffer.slice(wave.byteOffset, wave.byteOffset + wave.length);
    return { type: 'wave', revision, request, wav };
}

/** Both panels request a single WAV on click. Selection changes invalidate pending replies. */
export const audioPlayerScript = `
const audioPlayer = document.getElementById('player');
let playRequest = 0;
let waveUrl;
function clearPlayer() {
    playRequest++;
    audioPlayer.pause();
    audioPlayer.removeAttribute('src');
    audioPlayer.load();
    audioPlayer.hidden = true;
    if (waveUrl) URL.revokeObjectURL(waveUrl);
    waveUrl = undefined;
}
function playWave(data, revision) {
    if (data.revision !== revision || data.request !== playRequest || !(data.wav instanceof ArrayBuffer)) return;
    if (waveUrl) URL.revokeObjectURL(waveUrl);
    waveUrl = URL.createObjectURL(new Blob([data.wav], { type: 'audio/wav' }));
    audioPlayer.src = waveUrl;
    audioPlayer.hidden = false;
    // The native controls remain available if this webview requires another user gesture.
    audioPlayer.play().catch(() => {});
}
window.addEventListener('pagehide', clearPlayer);
`;
