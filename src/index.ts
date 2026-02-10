import express from 'express';
import seoGeneratorV5Router from './routes/seo-generator-v5';

const app = express();
const PORT = process.env.PORT || 3001;

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

app.get('/health', (req, res) => {
  res.json({ status: 'ok', version: 'v5-swarm', timestamp: new Date().toISOString() });
});

app.use('/api/seo-generator-v5', seoGeneratorV5Router);

app.listen(PORT, () => {
  console.log(`[SEO Generator V5] Swarm server running on port ${PORT}`);
  console.log(`[SEO Generator V5] API: http://localhost:${PORT}/api/seo-generator-v5`);
});

export default app;
