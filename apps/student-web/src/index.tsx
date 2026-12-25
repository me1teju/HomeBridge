import { render } from 'solid-js/web';
import App from './App.tsx';
import './styles.css';
import { startApp } from './lib/app.ts';
import { keepScreenOn } from './lib/wakeLock.ts';

startApp();
keepScreenOn();
render(() => <App />, document.getElementById('root')!);
