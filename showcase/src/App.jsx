import { useEffect, useState } from 'react';
import DitherPlanet from '../../client/src/components/DitherPlanet.jsx';
import Scene from '../../client/src/components/Scene.jsx';
import SettingsButton from '../../client/src/components/Settings.jsx';
import SplitFlap from '../../client/src/components/SplitFlap.jsx';

const LINKEDIN = ''; // profile or post URL; the button stays hidden while this is empty
const WORDS = ['TOGETHER', 'IN SYNC', 'OUT LOUD', 'ANYWHERE', 'AS ONE'];

const SHOTS = [
  ['01-home', 'Start or join', 'Create a room, or type a friend’s 6-digit code. Drag the line to switch between day and night.'],
  ['02a-room-light', 'One room', 'Everyone hears the same song at the same moment. The host can hand playback to a DJ or to the whole room.'],
  ['04-library', 'A shared library', 'Search every song anyone has added and press play. It works as a normal music player, no room needed.'],
  ['05-add-songs', 'Add your own songs', 'A name and a PIN is all it takes. Only the person who added a song can edit it.'],
  ['06-up-next', 'Up next', 'Line up songs without interrupting the one that’s playing.'],
  ['07-youtube-link', 'Paste a YouTube link', 'For a song the library doesn’t have yet.'],
];
const THEMES = [['02b-room-dark', 'Midnight Amber'], ['02c-room-forest', 'Forest'], ['03-themes', 'Theme settings']];

const Shot = ({ id, alt }) => <img className="shot" src={`/shots/${id}.webp`} width="1080" height="1350" alt={alt} loading="lazy" />;

export default function App() {
  const [w, setW] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setW((x) => (x + 1) % WORDS.length), 3000);
    return () => clearInterval(t);
  }, []);
  return (
    <>
      <Scene layout="pillars" intensity={0.35} />
      <div className="corner"><SettingsButton /></div>
      <header className="sc-hero wrap">
        <div>
          <p className="sc-name">Kyoumei</p>
          <h1>One room.<br />Every phone.<br /><em>The same second.</em></h1>
          <SplitFlap text={WORDS[w]} length={8} size="lg" />
        </div>
        <DitherPlanet className="sc-planet" />
      </header>

      <main className="wrap">
        <video className="sc-video" src="/demo.mp4" poster="/demo-poster.webp" width="1920" height="1080" controls playsInline preload="none"
          aria-label="Two-minute tour of Kyoumei with background music" />
        <div className="sc-shots">
          {SHOTS.map(([id, title, text]) => (
            <figure key={id}>
              <Shot id={id} alt={`Kyoumei screen: ${title}`} />
              <figcaption><h2>{title}</h2><p>{text}</p></figcaption>
            </figure>
          ))}
        </div>

        <section className="sc-block">
          <h2>Change the whole mood</h2>
          <p>Light, dark, black, eleven palettes, or colours taken from the album cover. The gear in the corner works on this page too.</p>
          <div className="sc-shots">
            {THEMES.map(([id, name]) => <figure key={id}><Shot id={id} alt={`Kyoumei in ${name}`} /><figcaption>{name}</figcaption></figure>)}
          </div>
        </section>

        <section className="sc-block card">
          <h2>How it stays in sync</h2>
          <ol className="sc-steps">
            <li><strong>The server remembers one thing:</strong> the moment the song started. Each phone plays its own copy.</li>
            <li><strong>Every phone checks its clock</strong> against the server a few times and trusts the fastest reply.</li>
            <li><strong>Small drift gets nudged,</strong> by playing up to 3% faster or slower. Anything over 0.3 seconds is corrected with a jump.</li>
          </ol>
          <p className="muted">In my last test, two browsers on one laptop were 4 ms apart.</p>
        </section>

        <section className="sc-block card">
          <h2>What I’m stuck on</h2>
          <p><strong>Storage.</strong> Where do you keep a song library that keeps growing, on a small budget?</p>
          <p><strong>New releases.</strong> Waiting for someone to upload each one is slow, and a real catalogue needs licences I don’t have.</p>
          <p>If you’ve worked on storage, streaming or music licensing, I’d like to hear how you’d do it.</p>
          {LINKEDIN && <a className="sc-btn" href={LINKEDIN}>Tell me on LinkedIn</a>}
        </section>
        <p className="muted sc-foot">The screenshots show demo songs with made-up titles. Big Buck Bunny is by the Blender Foundation, CC BY 3.0.</p>
      </main>
    </>
  );
}
