import React from 'react';
import { createRoot } from 'react-dom/client';
import ExplainItTwice from '../components/constructed/ExplainItTwice';

const container = document.getElementById('root');
if (!container) throw new Error('The standalone lesson requires a #root element.');

createRoot(container).render(<ExplainItTwice randomizeOnMount showBankControls rememberInTab />);
