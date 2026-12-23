// The recordings, made with Text to Speech itself. Every voice can read the lines, and every voice can introduce itself.
import heart from './assets/heart.mp3';
import bella from './assets/bella.mp3';
import nova from './assets/nova.mp3';
import sky from './assets/sky.mp3';
import michael from './assets/michael.mp3';
import adam from './assets/adam.mp3';
import emma from './assets/emma.mp3';
import george from './assets/george.mp3';
import helloHeart from './assets/hello-heart.mp3';
import helloBella from './assets/hello-bella.mp3';
import helloNova from './assets/hello-nova.mp3';
import helloSky from './assets/hello-sky.mp3';
import helloMichael from './assets/hello-michael.mp3';
import helloAdam from './assets/hello-adam.mp3';
import helloEmma from './assets/hello-emma.mp3';
import helloGeorge from './assets/hello-george.mp3';

export const CLIPS = {
  heart: { read: heart, hello: helloHeart },
  bella: { read: bella, hello: helloBella },
  nova: { read: nova, hello: helloNova },
  sky: { read: sky, hello: helloSky },
  michael: { read: michael, hello: helloMichael },
  adam: { read: adam, hello: helloAdam },
  emma: { read: emma, hello: helloEmma },
  george: { read: george, hello: helloGeorge },
};
