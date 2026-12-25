import '../../src/app.css';
import { afterEach } from 'vitest';
import { init } from '../../src/hooks.client';
import { closePage } from './kit/site';

document.documentElement.lang = 'en';
await init();

afterEach(closePage);
