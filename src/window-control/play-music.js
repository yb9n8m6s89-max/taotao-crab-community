// Executed by the Mac automation extension in JavaScript for Automation.
// Song and artist are positional arguments, never executable script text.
function run(argv) {
    const [title, artist = ''] = argv.map(value => value.trim());
    if (!title) throw Error('A song title is required.');
    const music = Application('com.apple.Music');
    const library = music.libraryPlaylists[0];
    const tracks = library.tracks.whose({name: title})();
    const requested = text => text.trim().normalize('NFC').toLowerCase();
    const found = tracks.find(track =>
        requested(track.name()) === requested(title) &&
        (!artist || requested(track.artist()) === requested(artist))
    );
    if (!found) return JSON.stringify({status: 'not_in_library', title, artist});
    const id = found.persistentID();
    music.play(found, {once: true});
    for (let attempt = 0; attempt < 12; attempt++) {
        if (music.playerState() === 'playing' && music.currentTrack.persistentID() === id) {
            return JSON.stringify({status: 'playing', title: found.name(), artist: found.artist()});
        }
        delay(0.25);
    }
    return JSON.stringify({status: 'playback_unconfirmed', title, artist});
}
