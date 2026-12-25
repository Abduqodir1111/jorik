try {
  if (localStorage.getItem("jorik-theme") === "dark") {
    document.documentElement.classList.add("dark");
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute("content", "#131923");
  }
} catch (e) {}
