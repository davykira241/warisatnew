class StatisticsManager {
    constructor() {
        this.counts = { ads: 0, trackers: 0, popups: 0 };
    }

    record(category) {
        if (!Object.hasOwn(this.counts, category)) {
            throw new Error('Catégorie de statistique Adblock invalide.');
        }
        this.counts[category] += 1;
    }

    getSnapshot() {
        return {
            ...this.counts,
            total: this.counts.ads + this.counts.trackers + this.counts.popups
        };
    }
}

module.exports = { StatisticsManager };
