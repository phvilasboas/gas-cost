(function exposeCalculations(root, factory) {
  const calculations = factory();
  if (typeof module === 'object' && module.exports) module.exports = calculations;
  root.GasCostCalculations = calculations;
}(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  function hasOdometer(entry) {
    return entry.odometer !== null && entry.odometer !== undefined && entry.odometer !== '' && Number.isFinite(Number(entry.odometer));
  }

  function compareEntriesChronologically(a, b) {
    return a.date.localeCompare(b.date)
      || String(a.time || '').localeCompare(String(b.time || ''))
      || String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
  }

  function compareEntriesNewestFirst(a, b) {
    return compareEntriesChronologically(b, a);
  }

  function calculateConsumption(entries, readings = []) {
    const ordered = [...entries.map(entry => ({ ...entry, independent: false })),
      ...readings.map(entry => ({ ...entry, independent: true }))].sort(compareEntriesChronologically);
    const samples = [];
    let previousFull = null;
    let liters = 0;
    let amount = 0;
    // Estimativas são snapshots do ciclo aberto, nunca amostras da média real.
    let estimateAnchor = null;
    let estimateLiters = 0;
    let estimateAmount = 0;
    let estimates = [];

    for (const entry of ordered) {
      if (!estimateAnchor) {
        if (!entry.independent && hasOdometer(entry)) estimateAnchor = entry;
      } else {
        if (!entry.independent) {
          estimateLiters += Number(entry.liters);
          estimateAmount += Number(entry.amount);
        }
        const distance = Number(entry.odometer) - Number(estimateAnchor.odometer);
        if (hasOdometer(entry) && distance > 0 && (estimateLiters > 0 || entry.independent)) {
          if (!entry.independent && entry.fullTank) {
            estimateAnchor = entry;
            estimateLiters = 0;
            estimateAmount = 0;
            estimates = [];
          } else {
            estimates.push({
              entryId: entry.id, date: entry.date, distance,
              liters: estimateLiters, amount: estimateAmount,
              kmPerLiter: estimateLiters > 0 ? distance / estimateLiters : null,
              costPerKm: estimateLiters > 0 ? estimateAmount / distance : null,
              fromDate: estimateAnchor.date,
              startsFull: Boolean(estimateAnchor.fullTank),
            });
          }
        }
      }
      // Leituras independentes nunca acumulam litros nem fecham ciclos medidos.
      if (entry.independent) continue;
      if (!previousFull) {
        if (entry.fullTank && hasOdometer(entry)) previousFull = entry;
        continue;
      }

      // Todo combustível colocado depois do tanque cheio inicial pertence ao ciclo,
      // mesmo que o abastecimento seja parcial e não possua hodômetro.
      liters += Number(entry.liters);
      amount += Number(entry.amount);

      // Somente um novo tanque completo com hodômetro encerra o ciclo.
      if (!entry.fullTank || !hasOdometer(entry)) continue;

      const distance = Number(entry.odometer) - Number(previousFull.odometer);
      if (distance <= 0 || liters <= 0) continue;

      samples.push({
        entryId: entry.id,
        date: entry.date,
        distance,
        liters,
        amount,
        kmPerLiter: distance / liters,
        costPerKm: amount / distance,
      });
      previousFull = entry;
      liters = 0;
      amount = 0;
    }

    const totalDistance = samples.reduce((sum, sample) => sum + sample.distance, 0);
    const totalLiters = samples.reduce((sum, sample) => sum + sample.liters, 0);
    const totalAmount = samples.reduce((sum, sample) => sum + sample.amount, 0);
    return {
      samples,
      estimates,
      kmPerLiter: totalLiters ? totalDistance / totalLiters : null,
      costPerKm: totalDistance ? totalAmount / totalDistance : null,
    };
  }

  function latestOdometer(entries = [], maintenance = [], readings = []) {
    return [...entries, ...maintenance, ...readings].filter(hasOdometer)
      .sort((a, b) => compareEntriesNewestFirst(a, b) || String(b.id || '').localeCompare(String(a.id || '')))[0] || null;
  }

  return { calculateConsumption, compareEntriesChronologically, compareEntriesNewestFirst, latestOdometer };
}));
