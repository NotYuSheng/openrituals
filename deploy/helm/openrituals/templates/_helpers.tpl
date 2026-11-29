{{- define "openrituals.name" -}}{{ .Release.Name }}{{- end }}
{{- define "openrituals.labels" -}}
app.kubernetes.io/part-of: openrituals
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end }}
{{- define "openrituals.image" -}}
{{ .root.Values.image.registry }}/openrituals-{{ .app }}:{{ .root.Values.image.tag | default .root.Chart.AppVersion }}
{{- end }}
{{- define "openrituals.secretName" -}}
{{ .Values.existingSecret | default (printf "%s-secrets" .Release.Name) }}
{{- end }}
{{- define "openrituals.pullPolicy" -}}
{{- $tag := .Values.image.tag | default .Chart.AppVersion | toString -}}
{{- .Values.image.pullPolicy | default (ternary "Always" "IfNotPresent" (eq $tag "latest")) -}}
{{- end }}
