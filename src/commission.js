function toNumber(value) {
  const number = Number.parseFloat(value || 0);
  return Number.isFinite(number) ? number : 0;
}

function roundMoney(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function computeCommission(hostingAmount, commissionRate) {
  return roundMoney(hostingAmount * commissionRate);
}

module.exports = {
  toNumber,
  roundMoney,
  computeCommission,
};
