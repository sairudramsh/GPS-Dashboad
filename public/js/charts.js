import { formatTime } from './state.js';

const charts = {};

function makeLineChart(canvasId, datasets) {
  const el = document.getElementById(canvasId);
  if (!el || !window.Chart) return null;
  return new Chart(el, {
    type: 'line',
    data: { labels: [], datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      spanGaps: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          position: 'top',
          labels: { color: '#cbd5e1', boxWidth: 10, usePointStyle: true, font: { size: 11 } }
        }
      },
      scales: {
        x: { ticks: { color: '#94a3b8', maxTicksLimit: 8 }, grid: { color: 'rgba(148,163,184,0.1)' } },
        y: { ticks: { color: '#94a3b8' }, grid: { color: 'rgba(148,163,184,0.1)' } }
      }
    }
  });
}

export function initCharts() {
  charts.ovEnv = makeLineChart('ovEnvChart', [
    { label: 'Temp (°C)', data: [], borderColor: '#f59e0b', backgroundColor: '#f59e0b', tension: 0.25, pointRadius: 2, borderWidth: 2 },
    { label: 'Humidity (%)', data: [], borderColor: '#22d3ee', backgroundColor: '#22d3ee', tension: 0.25, pointRadius: 2, borderWidth: 2 },
    { label: 'Gas (%)', data: [], borderColor: '#ef4444', backgroundColor: '#ef4444', tension: 0.25, pointRadius: 2, borderWidth: 2 },
    { label: 'Soil (%)', data: [], borderColor: '#10b981', backgroundColor: '#10b981', tension: 0.25, pointRadius: 2, borderWidth: 2 }
  ]);

  charts.monTempHum = makeLineChart('monTempHumChart', [
    { label: 'Temperature (°C)', data: [], borderColor: '#f59e0b', backgroundColor: '#f59e0b', tension: 0.25, pointRadius: 2, borderWidth: 2 },
    { label: 'Humidity (%)', data: [], borderColor: '#22d3ee', backgroundColor: '#22d3ee', tension: 0.25, pointRadius: 2, borderWidth: 2 }
  ]);

  charts.monGasSoil = makeLineChart('monGasSoilChart', [
    { label: 'MQ-135 Gas (%)', data: [], borderColor: '#ef4444', backgroundColor: '#ef4444', tension: 0.25, pointRadius: 2, borderWidth: 2 },
    { label: 'Soil Moisture (%)', data: [], borderColor: '#10b981', backgroundColor: '#10b981', tension: 0.25, pointRadius: 2, borderWidth: 2 }
  ]);

  charts.anTempHum = makeLineChart('anTempHumChart', [
    { label: 'Temperature (°C)', data: [], borderColor: '#f59e0b', backgroundColor: '#f59e0b', tension: 0.2, pointRadius: 1.5, borderWidth: 2 },
    { label: 'Humidity (%)', data: [], borderColor: '#22d3ee', backgroundColor: '#22d3ee', tension: 0.2, pointRadius: 1.5, borderWidth: 2 }
  ]);

  charts.anGasSoil = makeLineChart('anGasSoilChart', [
    { label: 'MQ-135 Gas (%)', data: [], borderColor: '#ef4444', backgroundColor: '#ef4444', tension: 0.2, pointRadius: 1.5, borderWidth: 2 },
    { label: 'Soil Moisture (%)', data: [], borderColor: '#10b981', backgroundColor: '#10b981', tension: 0.2, pointRadius: 1.5, borderWidth: 2 }
  ]);
}

export function updateLiveCharts(history) {
  const slice = history.slice(-24);
  const labels = slice.map((r) => formatTime(r.received_at));

  if (charts.ovEnv) {
    charts.ovEnv.data.labels = labels;
    charts.ovEnv.data.datasets[0].data = slice.map((r) => r.temperature ?? null);
    charts.ovEnv.data.datasets[1].data = slice.map((r) => r.humidity ?? null);
    charts.ovEnv.data.datasets[2].data = slice.map((r) => r.gas_percent ?? null);
    charts.ovEnv.data.datasets[3].data = slice.map((r) => r.soil_percent ?? null);
    charts.ovEnv.update();
  }

  if (charts.monTempHum) {
    charts.monTempHum.data.labels = labels;
    charts.monTempHum.data.datasets[0].data = slice.map((r) => r.temperature ?? null);
    charts.monTempHum.data.datasets[1].data = slice.map((r) => r.humidity ?? null);
    charts.monTempHum.update();
  }

  if (charts.monGasSoil) {
    charts.monGasSoil.data.labels = labels;
    charts.monGasSoil.data.datasets[0].data = slice.map((r) => r.gas_percent ?? null);
    charts.monGasSoil.data.datasets[1].data = slice.map((r) => r.soil_percent ?? null);
    charts.monGasSoil.update();
  }
}

export function updateAnalyticsCharts(rows) {
  const ordered = [...rows].reverse();
  const labels = ordered.map((r) => formatTime(r.received_at));

  if (charts.anTempHum) {
    charts.anTempHum.data.labels = labels;
    charts.anTempHum.data.datasets[0].data = ordered.map((r) => r.temperature ?? null);
    charts.anTempHum.data.datasets[1].data = ordered.map((r) => r.humidity ?? null);
    charts.anTempHum.update();
  }

  if (charts.anGasSoil) {
    charts.anGasSoil.data.labels = labels;
    charts.anGasSoil.data.datasets[0].data = ordered.map((r) => r.gas_percent ?? null);
    charts.anGasSoil.data.datasets[1].data = ordered.map((r) => r.soil_percent ?? null);
    charts.anGasSoil.update();
  }
}
