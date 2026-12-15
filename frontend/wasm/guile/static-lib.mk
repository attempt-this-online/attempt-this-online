# Automake doesn't attach its BUILT_SOURCES to this standalone archive.
.PHONY: ato-static-lib
ato-static-lib: $(BUILT_SOURCES)
	$(MAKE) libguile-3.0.la
