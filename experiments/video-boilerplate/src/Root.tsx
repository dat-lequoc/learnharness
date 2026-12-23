import {Composition} from 'remotion';
import {Main} from './Main';
import settings from '../video.settings.json';

// Replace or extend this registration when authoring the video.
export function Root() {
  return <Composition {...settings} component={Main}/>;
}
