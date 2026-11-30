// Yiqi TV chooser test source (ASCII stub)
const yiqiTestSource = {
  request: async (action, options) => ({
    code: 0,
    data: {
      action,
      source: "yiqi-test-source",
      title: "Yiqi test source",
    },
  }),
};

module.exports = yiqiTestSource;
