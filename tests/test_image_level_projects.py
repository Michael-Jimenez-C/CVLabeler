import unittest

from cvlabeler.application.exporters import coco_files
from cvlabeler.application.label_import import image_done
from cvlabeler.application.preprocessing import map_classes, validate_image_steps
from cvlabeler.application.service import combine_task_work, merge_questions, normalize_questions, project_questions, validated_task_data
from cvlabeler.domain import ProjectType
from cvlabeler.infrastructure.database import Project, Task
from cvlabeler.presentation.schemas import AnnotationsInput, LabelImageInput, QuestionInput

CLASSES = [{"id": 0, "name": "perro", "color": "#ffffff"}, {"id": 1, "name": "gato", "color": "#000000"}]


def project(project_type, classes=()):
    return Project(name="p", project_type=int(project_type), project_metadata={"classes": list(classes)})


def label(class_id):
    return {"id": str(class_id), "class_id": class_id, "type": "classification"}


def pair(question, answer):
    return {"id": question, "question": question, "answer": answer}


class MultiLabelTest(unittest.TestCase):
    target = project(ProjectType.MULTILABEL_CLASSIFICATION, CLASSES)

    def save(self, *annotations, done=True):
        return validated_task_data(self.target, AnnotationsInput(annotations=list(annotations), done=done))

    def test_accepts_several_classes_or_none(self):
        self.assertEqual(self.save(label(0), label(1)), {"annotations": [label(0), label(1)]})
        self.assertEqual(self.save(), {"annotations": []})

    def test_rejects_repeated_classes_and_shapes(self):
        with self.assertRaises(ValueError):
            self.save(label(0), {**label(0), "id": "otra"})
        with self.assertRaises(ValueError):
            self.save({"id": "a", "class_id": 0, "type": "box", "x": 0, "y": 0, "width": 1, "height": 1})

    def test_joining_classes_does_not_repeat_labels(self):
        self.assertEqual(map_classes({"annotations": [label(0), label(1)]}, {1: 0}), {"annotations": [label(0)]})

    def test_coco_has_one_annotation_per_class(self):
        entry = {"task_id": "t", "file_name": "images/train/a.jpg", "width": 10, "height": 10}
        self.assertEqual(coco_files(self.target, [entry], {"t": self.save(label(0), label(1))})["train/_annotations.coco.json"].count('"category_id"'), 2)


class VisualQaTest(unittest.TestCase):
    target = project(ProjectType.VISUAL_QA)

    def save(self, *pairs, done=True, **data):
        return validated_task_data(self.target, AnnotationsInput(annotations=[], qa=list(pairs), done=done, **data))

    def test_done_needs_every_answer(self):
        self.assertEqual(self.save(pair("¿Color?", " rojo "))["qa"], [pair("¿Color?", "rojo")])
        self.assertEqual(self.save(pair("¿Color?", ""), done=False)["qa"], [pair("¿Color?", "")])
        for pairs in ([], [pair("¿Color?", " ")], [pair("", "rojo")]):
            with self.assertRaises(ValueError):
                self.save(*pairs)

    def test_closed_answers_use_the_project_options(self):
        target = project(ProjectType.VISUAL_QA)
        target.project_metadata["questions"] = normalize_questions(
            [
                QuestionInput(text="¿Qué ves?"),
                QuestionInput(text="¿Nítida?", type="single", options=["Sí", "No"]),
                QuestionInput(text="¿Qué hay?", type="multiple", options=["Árbol", "Banco", "Perro"]),
            ]
        )

        def save(question, answer, previous=None):
            data = AnnotationsInput(annotations=[], qa=[pair(question, answer)], done=False)
            return validated_task_data(target, data, previous)["qa"][0]["answer"]

        self.assertEqual(save("¿Qué ves?", "Un parque"), "Un parque")
        self.assertEqual(save("¿nítida?", " sí "), "Sí")
        self.assertEqual(save("¿Qué hay?", ["perro", "Árbol", "perro"]), ["Árbol", "Perro"])
        self.assertEqual(save("¿Qué hay?", "banco"), ["Banco"])
        self.assertEqual(save("¿Qué hay?", []), "")
        for question, answer in (("¿Nítida?", "Quizá"), ("¿Nítida?", ["Sí"]), ("¿Qué hay?", ["Gato"]), ("¿Qué ves?", ["a", "b"])):
            with self.assertRaises(ValueError):
                save(question, answer)
        # Una opción retirada solo vale donde ya estaba guardada.
        self.assertEqual(save("¿Nítida?", "Quizá", {"qa": [pair("¿Nítida?", "Quizá")]}), "Quizá")
        self.assertEqual(save("¿Qué hay?", ["Gato", "Perro"], {"qa": [pair("¿Qué hay?", ["Gato"])]}), ["Perro", "Gato"])

    def test_closed_questions_need_distinct_options(self):
        for data in (
            {"type": "single", "options": ["Sí"]},
            {"type": "multiple", "options": ["Sí", "sí"]},
            {"type": "single", "options": ["Sí", " "]},
            {"options": ["Sí", "No"]},
        ):
            with self.assertRaises(ValueError):
                normalize_questions([QuestionInput(text="A", **data)])

    def test_plain_questions_are_free_text(self):
        plain = {"text": "A", "type": "text", "options": []}
        self.assertEqual(QuestionInput.model_validate("A").model_dump(), plain)
        self.assertEqual(project_questions(Project(project_metadata={"questions": ["A"]})), [plain])

    def test_merging_projects_joins_the_options(self):
        def target(text, kind, *options):
            return Project(project_metadata={"questions": [{"text": text, "type": kind, "options": list(options)}]})

        self.assertEqual(
            merge_questions([target("A", "single", "Sí", "No"), target("a", "single", "no", "Quizá")]),
            [{"text": "A", "type": "single", "options": ["Sí", "No", "Quizá"]}],
        )
        with self.assertRaises(ValueError):
            merge_questions([target("A", "single", "Sí", "No"), target("A", "text")])

    def test_other_projects_reject_questions(self):
        with self.assertRaises(ValueError):
            validated_task_data(project(ProjectType.CLASSIFICATION, CLASSES), AnnotationsInput(annotations=[], qa=[], done=False))

    def test_merge_keeps_the_answers_of_both(self):
        kept = Task(data={"annotations": [], "qa": [pair("A", "1"), pair("B", "")]}, done=True)
        other = Task(data={"annotations": [], "qa": [pair("a", "2"), pair("B", "3"), pair("C", "")]}, done=False)
        self.assertEqual(combine_task_work(kept, other, ProjectType.VISUAL_QA), ({"annotations": [], "qa": [pair("A", "1"), pair("B", "3")]}, True))

    def test_imported_questions_without_answer_stay_pending(self):
        self.assertFalse(image_done(LabelImageInput(file_name="a.jpg", qa=[pair("A", "")])))
        self.assertTrue(image_done(LabelImageInput(file_name="a.jpg", qa=[pair("A", "1")])))

    def test_image_level_projects_reject_tiling(self):
        for project_type in (ProjectType.MULTILABEL_CLASSIFICATION, ProjectType.VISUAL_QA):
            with self.assertRaises(ValueError):
                validate_image_steps(project_type, {"tile": {"columns": 2, "rows": 2}})
